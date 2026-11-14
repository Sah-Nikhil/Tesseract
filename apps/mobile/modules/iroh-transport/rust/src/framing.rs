//! HTTP/1.1 over one QUIC bidirectional stream per request (plan D1, contract
//! "HTTP framing").
//!
//! The phone opens a stream with `open_bi`, runs hyper's `http1` client handshake on it,
//! sends one request, and finishes its send half as soon as the request body has been
//! written: the desktop's accept loop reads to the end of the stream, so a request that
//! never finishes would hang until a timeout. The desktop finishes its half after the
//! response body. A stream is never reused for a second request; the QUIC connection
//! under it is.

use std::io;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};

use bytes::{Buf, Bytes};
use http_body::{Body, Frame, SizeHint};
use http_body_util::combinators::UnsyncBoxBody;
use http_body_util::{BodyExt, Empty, Full};
use iroh::endpoint::{Connection, RecvStream, SendStream, VarInt};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

use crate::errors::{chain_text, from_established, IrohError};

/// The protocol both ends speak. The desktop crate declares the same literal, and a
/// `scripts/lib` test keeps the two equal.
pub const ALPN: &[u8] = b"tesseract/1";

/// A request body before `send` wraps it.
pub type RequestBody = UnsyncBoxBody<Bytes, io::Error>;

pub fn empty_body() -> RequestBody {
    Empty::<Bytes>::new().map_err(|never| match never {}).boxed_unsync()
}

pub fn text_body(text: String) -> RequestBody {
    Full::new(Bytes::from(text)).map_err(|never| match never {}).boxed_unsync()
}

/// A request body that records the moment hyper has taken all of it, so the stream
/// under it knows when to finish its send half (`QuicIo::poll_flush`).
///
/// hyper sees the end of a body in one of three ways, and each sets the flag:
/// `is_end_stream` (an empty body before it writes the head, or the last data frame of
/// a sized one), `poll_frame` returning `None`, or, for a body sent with a
/// `Content-Length`, the frame that brings the bytes sent up to that length: hyper
/// stops polling a body once its length is reached, so a streamed file never gets to
/// say `None`. A body that fails never sets the flag, so its stream is reset rather
/// than finished, and the desktop sees a broken request instead of a short one.
pub struct EndSignal<B> {
    inner: B,
    taken: Arc<AtomicBool>,
    /// Bytes still to come when the body's length is known.
    remaining: Option<u64>,
}

impl<B: Body> EndSignal<B> {
    /// `length` is the request's `Content-Length`, if it has one; otherwise the body's
    /// own exact size, if it knows it.
    pub fn new(inner: B, taken: Arc<AtomicBool>, length: Option<u64>) -> Self {
        let remaining = length.or_else(|| inner.size_hint().exact());
        EndSignal { inner, taken, remaining }
    }
}

impl<B: Body + Unpin> Body for EndSignal<B> {
    type Data = B::Data;
    type Error = B::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Self::Data>, Self::Error>>> {
        let polled = Pin::new(&mut self.inner).poll_frame(cx);
        match &polled {
            Poll::Ready(None) => self.taken.store(true, Ordering::Release),
            Poll::Ready(Some(Ok(frame))) => {
                let sent = frame.data_ref().map_or(0, |data| data.remaining() as u64);
                let length_reached = match self.remaining.as_mut() {
                    Some(left) => {
                        *left = left.saturating_sub(sent);
                        *left == 0
                    }
                    None => false,
                };
                if length_reached || self.inner.is_end_stream() {
                    self.taken.store(true, Ordering::Release);
                }
            }
            _ => {}
        }
        polled
    }

    fn is_end_stream(&self) -> bool {
        let end = self.inner.is_end_stream();
        if end {
            self.taken.store(true, Ordering::Release);
        }
        end
    }

    fn size_hint(&self) -> SizeHint {
        self.inner.size_hint()
    }
}

/// One QUIC stream pair as the single read/write object hyper drives.
///
/// The send half is finished at the first flush after the request body was taken
/// (hyper writes everything it has buffered before it flushes the stream), or at
/// shutdown, whichever comes first. Dropped unfinished (a cancelled call, a body that
/// failed, a response that came before the body was sent) it is reset instead: noq
/// would otherwise finish it on drop, and a cut-off upload would end like a whole one.
pub struct QuicIo {
    send: SendStream,
    recv: RecvStream,
    body_taken: Arc<AtomicBool>,
    finished: bool,
}

impl QuicIo {
    pub fn new(send: SendStream, recv: RecvStream, body_taken: Arc<AtomicBool>) -> Self {
        QuicIo { send, recv, body_taken, finished: false }
    }

    fn finish(&mut self) {
        if !self.finished {
            self.finished = true;
            // Err only when the desktop already stopped or reset the stream.
            let _ = self.send.finish();
        }
    }
}

impl AsyncRead for QuicIo {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        AsyncRead::poll_read(Pin::new(&mut self.recv), cx, buf)
    }
}

impl AsyncWrite for QuicIo {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        if self.finished {
            return Poll::Ready(Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "the request half of this stream is already finished",
            )));
        }
        AsyncWrite::poll_write(Pin::new(&mut self.send), cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        // A QUIC send stream has nothing to flush: written bytes are already queued.
        if self.body_taken.load(Ordering::Acquire) {
            self.finish();
        }
        Poll::Ready(Ok(()))
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.finish();
        Poll::Ready(Ok(()))
    }
}

impl Drop for QuicIo {
    fn drop(&mut self) {
        if !self.finished {
            let _ = self.send.reset(VarInt::from_u32(0));
        }
    }
}

/// hyper's connection task for one stream, stopped when the exchange is dropped.
pub struct Driver(tokio::task::JoinHandle<()>);

impl Drop for Driver {
    fn drop(&mut self) {
        // A no-op once the task has finished (the normal end of an exchange).
        self.0.abort();
    }
}

/// A response whose head has arrived. The body streams from `body`; `driver` keeps the
/// stream moving and must outlive the body read.
pub struct Exchange {
    pub parts: http::response::Parts,
    pub body: hyper::body::Incoming,
    pub conn: Connection,
    pub driver: Driver,
}

/// Send `req` on a stream the caller opened on `conn`, and wait for the response head.
/// Must run inside a Tokio runtime (hyper's connection task is spawned onto it).
pub async fn send(
    conn: Connection,
    send: SendStream,
    recv: RecvStream,
    req: http::Request<RequestBody>,
) -> Result<Exchange, IrohError> {
    let taken = Arc::new(AtomicBool::new(false));
    let io = hyper_util::rt::TokioIo::new(QuicIo::new(send, recv, taken.clone()));
    let (mut sender, connection) = hyper::client::conn::http1::Builder::new()
        .handshake::<_, EndSignal<RequestBody>>(io)
        .await
        .map_err(|e| established_error(&conn, "http handshake", &e))?;
    let driver = Driver(tokio::spawn(async move {
        // Ends after the response body, or with the stream's error, which the body
        // read reports itself.
        let _ = connection.await;
    }));
    let length = req
        .headers()
        .get(http::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok());
    let res = sender
        .send_request(req.map(|body| EndSignal::new(body, taken, length)))
        .await
        .map_err(|e| established_error(&conn, "sending the request", &e))?;
    // One request per stream: with the sender gone, hyper shuts the connection down
    // once this response is done instead of waiting for another request.
    drop(sender);
    let (parts, body) = res.into_parts();
    Ok(Exchange { parts, body, conn, driver })
}

/// A failure on a connection that existed: what failed, every cause hyper gives, and
/// the connection's close reason if it has one (which may say "not paired").
pub fn established_error(
    conn: &Connection,
    what: &str,
    e: &(dyn std::error::Error + 'static),
) -> IrohError {
    from_established(conn.close_reason().as_ref(), format!("{what}: {}", chain_text(e)))
}

/// Read a response body whole, up to `limit` bytes.
pub async fn collect_small(
    conn: &Connection,
    body: hyper::body::Incoming,
    limit: usize,
) -> Result<Bytes, IrohError> {
    match http_body_util::Limited::new(body, limit).collect().await {
        Ok(collected) => Ok(collected.to_bytes()),
        Err(e) => {
            if e.downcast_ref::<http_body_util::LengthLimitError>().is_some() {
                Err(IrohError::Connection(format!("the response is larger than {limit} bytes")))
            } else {
                Err(established_error(conn, "reading the response", e.as_ref()))
            }
        }
    }
}

/// The request as hyper sends it. `host` is the desktop's EndpointId: HTTP/1.1 needs a
/// Host header, and the desktop routes on the path alone.
pub fn build_request(
    host: &str,
    method: &str,
    path: &str,
    headers: &[(String, String)],
    body: RequestBody,
) -> Result<http::Request<RequestBody>, IrohError> {
    if !path.starts_with('/') {
        return Err(IrohError::InvalidInput(format!("path must start with '/': {path:?}")));
    }
    let method = http::Method::from_bytes(method.as_bytes())
        .map_err(|_| IrohError::InvalidInput(format!("invalid method {method:?}")))?;
    let mut builder = http::Request::builder()
        .method(method)
        .uri(path)
        .header(http::header::HOST, host);
    for (name, value) in headers {
        if name.eq_ignore_ascii_case("host") {
            continue;
        }
        builder = builder.header(name.as_str(), value.as_str());
    }
    builder
        .body(body)
        .map_err(|e| IrohError::InvalidInput(format!("request: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block<T>(f: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(f)
    }

    #[test]
    fn v0_32_alpn_is_tesseract_1() {
        assert_eq!(ALPN, b"tesseract/1");
    }

    #[test]
    fn v0_32_an_empty_body_is_taken_before_any_frame() {
        let taken = Arc::new(AtomicBool::new(false));
        let body = EndSignal::new(empty_body(), taken.clone(), None);
        // hyper asks this before writing the head and then never polls the body.
        assert!(body.is_end_stream());
        assert!(taken.load(Ordering::Acquire));
    }

    #[test]
    fn v0_32_a_body_is_taken_only_after_its_last_frame() {
        let taken = Arc::new(AtomicBool::new(false));
        let stream = futures_util::stream::iter(vec![
            Ok::<_, io::Error>(Frame::data(Bytes::from_static(b"one"))),
            Ok(Frame::data(Bytes::from_static(b"two"))),
        ]);
        let mut body = EndSignal::new(http_body_util::StreamBody::new(stream).boxed_unsync(), taken.clone(), None);
        assert!(!body.is_end_stream());
        block(async {
            assert!(body.frame().await.is_some());
            assert!(!taken.load(Ordering::Acquire), "one frame of two is not the whole body");
            assert!(body.frame().await.is_some());
            assert!(body.frame().await.is_none());
        });
        assert!(taken.load(Ordering::Acquire));
    }

    #[test]
    fn v0_32_a_sized_body_is_taken_with_its_last_data_frame() {
        let taken = Arc::new(AtomicBool::new(false));
        let mut body = EndSignal::new(text_body("{}".into()), taken.clone(), None);
        assert!(!body.is_end_stream());
        block(async {
            // hyper stops polling once `is_end_stream` says so after this frame.
            assert!(body.frame().await.is_some());
        });
        assert!(taken.load(Ordering::Acquire));
    }

    #[test]
    fn v0_32_a_failing_body_is_never_taken() {
        let taken = Arc::new(AtomicBool::new(false));
        let stream = futures_util::stream::iter(vec![Err::<Frame<Bytes>, _>(io::Error::other("disk"))]);
        let mut body = EndSignal::new(http_body_util::StreamBody::new(stream).boxed_unsync(), taken.clone(), Some(10));
        block(async {
            assert!(matches!(body.frame().await, Some(Err(_))));
        });
        assert!(!taken.load(Ordering::Acquire), "a broken upload must be reset, not finished");
    }

    /// A streamed file sent with a `Content-Length`: hyper stops polling once that many
    /// bytes went out, so reaching the length is what marks the body taken.
    #[test]
    fn v0_32_a_streamed_body_with_a_length_is_taken_at_its_last_byte() {
        let taken = Arc::new(AtomicBool::new(false));
        let stream = futures_util::stream::iter(vec![
            Ok::<_, io::Error>(Frame::data(Bytes::from_static(b"12345"))),
            Ok(Frame::data(Bytes::from_static(b"67890"))),
        ]);
        let mut body = EndSignal::new(http_body_util::StreamBody::new(stream).boxed_unsync(), taken.clone(), Some(10));
        block(async {
            assert!(body.frame().await.is_some());
            assert!(!taken.load(Ordering::Acquire), "5 of 10 bytes");
            assert!(body.frame().await.is_some());
            assert!(taken.load(Ordering::Acquire), "all 10 bytes, before hyper would ever poll again");
        });
    }

    #[test]
    fn v0_32_build_request_sets_host_and_refuses_bad_input() {
        let headers = vec![
            ("authorization".to_string(), "Bearer t".to_string()),
            ("Host".to_string(), "evil".to_string()),
        ];
        let req = build_request("abcd", "POST", "/sync/push?x=1", &headers, empty_body()).unwrap();
        assert_eq!(req.method(), http::Method::POST);
        assert_eq!(req.uri(), "/sync/push?x=1");
        assert_eq!(req.headers()[http::header::HOST], "abcd");
        assert_eq!(req.headers().get_all(http::header::HOST).iter().count(), 1);
        assert_eq!(req.headers()["authorization"], "Bearer t");
        assert!(matches!(
            build_request("abcd", "GET", "health", &[], empty_body()),
            Err(IrohError::InvalidInput(_))
        ));
        assert!(matches!(
            build_request("abcd", "GE T", "/health", &[], empty_body()),
            Err(IrohError::InvalidInput(_))
        ));
    }
}
