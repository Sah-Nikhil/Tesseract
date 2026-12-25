// v0.31.12: an attachment travels between the phone's disk and the desktop as a file,
// never as bytes in memory. Pure, for jest; `api/client.ts` holds the route and makes
// the two native calls (`File.upload`, `File.downloadFileAsync`).
//
// The 2026-09-30 phone: a 150 MB shared video was read whole (`File.arrayBuffer()`) to
// hand it to `fetch`. Android gives the app a 256 MB heap, the read wanted one 150 MB
// block of it, and every sync ended in `OutOfMemoryError`. The share sheet takes files
// up to 200 MB (`ShareItem.MAX_BYTES`), so anything over about 90 MB was accepted and
// could never be sent. expo-file-system's upload writes the file to the socket 8 KB at
// a time instead, and its download writes the response straight to the destination.

import type { Attachment } from '@tesseract/shared';
import { VAULT_ID_HEADER } from '@tesseract/shared';

import { isTerminalAuthFailure, refusedByAnotherVault } from './pairing-payload';
import { authHeaders } from './sync-compat';

export interface TransferRequest {
  url: string;
  headers: Record<string, string>;
}

/** `PUT /attachments/:id?objectId=…`: the body is the file, `Content-Type` its MIME
 *  type (the desktop picks the stored file's extension from it). */
export function attachmentUploadRequest(
  base: string,
  token: string,
  attachment: { id: string; objectId: string; mimeType: string | null },
): TransferRequest {
  const id = encodeURIComponent(attachment.id);
  const objectId = encodeURIComponent(attachment.objectId);
  return {
    url: `${base}/attachments/${id}?objectId=${objectId}`,
    // v0.37.1 round 10 (ADR-0059): with this phone's sync protocol, like every request.
    headers: {
      ...authHeaders(token),
      'Content-Type': attachment.mimeType || 'application/octet-stream',
    },
  };
}

/** `GET /attachments/:id`. */
export function attachmentDownloadRequest(base: string, token: string, id: string): TransferRequest {
  return {
    url: `${base}/attachments/${encodeURIComponent(id)}`,
    headers: authHeaders(token),
  };
}

/** What the desktop's answer to an upload means. The same four endings `request` has. */
export type UploadOutcome =
  /** Stored. `attachment.filePath` is where the desktop put it. */
  | { kind: 'ok'; attachment: Attachment }
  /** Our own Vault refused the token: this phone is no longer paired. */
  | { kind: 'unauthorized' }
  /** A different Vault answered at this address (v0.30.2). Keep the pairing, drop the
   *  route: the desktop we paired with is not there right now. */
  | { kind: 'unreachable'; status: number }
  /** The desktop answered and did not store the file. */
  | { kind: 'error'; status: number; body: string };

/** What the native upload hands back: every HTTP answer, non-2xx included. */
export interface UploadAnswer {
  status: number;
  headers?: Record<string, string> | null;
  body?: string | null;
}

export function uploadOutcome(answer: UploadAnswer, pairedVaultId: string): UploadOutcome {
  const { status } = answer;
  const body = answer.body ?? '';
  if (isTerminalAuthFailure(status)) {
    return refusedByAnotherVault(headerValue(answer.headers, VAULT_ID_HEADER), pairedVaultId)
      ? { kind: 'unreachable', status }
      : { kind: 'unauthorized' };
  }
  if (status < 200 || status >= 300) return { kind: 'error', status, body };
  const attachment = parseAttachment(body);
  // A 2xx the phone cannot read is not a finished upload: the row keeps `needs_push`
  // and the next run sends the file again, which the desktop's upsert-by-id absorbs.
  return attachment ? { kind: 'ok', attachment } : { kind: 'error', status, body };
}

/** Header names are case-insensitive, and OkHttp hands them over lower-cased. */
function headerValue(headers: UploadAnswer['headers'], name: string): string | null {
  if (!headers) return null;
  const wanted = name.toLowerCase();
  const key = Object.keys(headers).find((k) => k.toLowerCase() === wanted);
  return key === undefined ? null : headers[key];
}

function parseAttachment(body: string): Attachment | null {
  try {
    const parsed = JSON.parse(body) as { filePath?: unknown } | null;
    return typeof parsed?.filePath === 'string' ? (parsed as Attachment) : null;
  } catch {
    return null;
  }
}

/** Why a download did not finish. */
export type DownloadFailure =
  /** No HTTP answer: no route, the connection broke part-way, or the disk refused. */
  | { kind: 'no-answer' }
  /** 401. The download reports no headers, so whether our Vault or another one said
   *  it is left to the `/health` walk that follows. */
  | { kind: 'unauthorized' }
  | { kind: 'error'; status: number };

/**
 * The native download rejects on a non-2xx answer with the status only inside its
 * message (`Unable to download a file: response has status: 404`, without the second colon on
 * iOS); there is no status field. A message without that sentence is a transfer that got no answer. Should Expo
 * reword it, every failure reads as `no-answer`: the route is dropped and the next
 * request's walk still finds a revoked token, so nothing is unpaired wrongly.
 */
export function downloadFailure(error: unknown): DownloadFailure {
  const message = error instanceof Error ? error.message : String(error);
  const match = /response has status:? (\d{3})\b/.exec(message);
  if (!match) return { kind: 'no-answer' };
  const status = Number(match[1]);
  return isTerminalAuthFailure(status) ? { kind: 'unauthorized' } : { kind: 'error', status };
}
