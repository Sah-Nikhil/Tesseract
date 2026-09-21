//! v0.28 (ADR-0044) — audio decoding for the transcription slot.
//!
//! Turns the phone's `attachments/{uuid}.m4a` into the one thing `whisper.cpp`
//! accepts: 16 kHz mono 16-bit PCM, framed as a WAV. Two reasons it lives here and
//! not inside the slot host:
//!
//! 1. **`whisper-server` cannot open an m4a.** Its `--convert` flag says so —
//!    *"Convert audio to WAV, requires ffmpeg on the server"*. Shipping ffmpeg means
//!    a second large runtime binary to fetch, version and keep; this is a crate.
//! 2. **Everything here is a pure function over bytes**, so it is testable in
//!    `cargo test --lib` with no model, no subprocess and no network. That matters
//!    more than usual: a decoder that returns plausible samples at the *wrong rate*
//!    produces a transcript that is confidently garbage rather than an error, and
//!    nothing downstream can tell the difference.
//!
//! The output is deliberately a WAV rather than a float array, because the server
//! takes a file upload on `/inference`, not a sample buffer. It is built in memory —
//! no temp file, no `--tmp-dir`, no ffmpeg anywhere in the path.

use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

use crate::sync::config::WHISPER_SAMPLE_RATE;

/// Decoded audio, already mono and already at [`WHISPER_SAMPLE_RATE`].
#[derive(Debug, Clone, PartialEq)]
pub struct Pcm {
    pub samples: Vec<f32>,
    pub sample_rate: u32,
}

impl Pcm {
    pub fn duration_secs(&self) -> f64 {
        if self.sample_rate == 0 {
            return 0.0;
        }
        self.samples.len() as f64 / f64::from(self.sample_rate)
    }
}

/// Decode compressed audio into mono 16 kHz samples.
///
/// `hint_ext` is the file extension (`"m4a"`), which lets symphonia skip probing
/// formats it would otherwise have to guess at. It is a hint only — a mislabelled
/// file still probes correctly, and an unsupported one still fails by name.
pub fn decode_to_mono_16k(bytes: Vec<u8>, hint_ext: Option<&str>) -> Result<Pcm, String> {
    if bytes.is_empty() {
        return Err("audio file is empty".to_string());
    }

    let mss = MediaSourceStream::new(Box::new(std::io::Cursor::new(bytes)), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = hint_ext {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        // The container was not recognised at all. Name that plainly: the common
        // cause is an attachment that is not audio, not a corrupt m4a.
        .map_err(|e| format!("unrecognised audio container: {e}"))?;

    let mut format = probed.format;
    let track = format
        .default_track()
        .ok_or("the audio file has no playable track")?;
    let track_id = track.id;
    let codec = track.codec_params.codec;

    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        // ADR-0044: "Great, with minor issues" is not a guarantee, and this is the
        // path an HE-AAC or ALAC file takes. Say which codec was refused — a silent
        // empty transcript would be indistinguishable from a silent recording.
        .map_err(|e| format!("unsupported audio codec ({codec:?}): {e}"))?;

    let mut source_rate: u32 = 0;
    let mut channels: usize = 0;
    let mut interleaved: Vec<f32> = Vec::new();

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            // Both of these mean "the stream ended", not "something broke".
            Err(SymphoniaError::IoError(ref e))
                if e.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break
            }
            Err(SymphoniaError::ResetRequired) => break,
            Err(e) => return Err(format!("error reading audio stream: {e}")),
        };
        if packet.track_id() != track_id {
            continue;
        }
        match decoder.decode(&packet) {
            Ok(decoded) => {
                let spec = *decoded.spec();
                if source_rate == 0 {
                    source_rate = spec.rate;
                    channels = spec.channels.count();
                }
                let mut buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
                buf.copy_interleaved_ref(decoded);
                interleaved.extend_from_slice(buf.samples());
            }
            // A damaged packet mid-file should cost that packet, not the memo. The
            // same tolerance whisper itself applies to a lossy stream.
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(e) => return Err(format!("error decoding audio: {e}")),
        }
    }

    if source_rate == 0 || channels == 0 {
        return Err("the audio file decoded to no frames".to_string());
    }

    let mono = downmix_to_mono(&interleaved, channels);
    let samples = resample_linear(&mono, source_rate, WHISPER_SAMPLE_RATE);

    Ok(Pcm {
        samples,
        sample_rate: WHISPER_SAMPLE_RATE,
    })
}

/// Average the channels. Averaging rather than taking channel 0 because a stereo
/// recording with one dead channel is a real thing a phone produces, and dropping
/// the live one would transcribe silence with no error anywhere.
pub fn downmix_to_mono(interleaved: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return interleaved.to_vec();
    }
    interleaved
        .chunks_exact(channels)
        .map(|frame| frame.iter().sum::<f32>() / channels as f32)
        .collect()
}

/// Linear resample to `to_rate`.
///
/// Deliberately linear and deliberately not a windowed-sinc: whisper's front end is
/// a 80-bin log-mel spectrogram over 25 ms windows, which discards the high-frequency
/// detail a better kernel would preserve. A resampler crate here would add a
/// dependency to improve something the model then throws away.
pub fn resample_linear(input: &[f32], from_rate: u32, to_rate: u32) -> Vec<f32> {
    if from_rate == 0 || to_rate == 0 || input.is_empty() {
        return Vec::new();
    }
    if from_rate == to_rate {
        return input.to_vec();
    }
    let ratio = f64::from(to_rate) / f64::from(from_rate);
    let out_len = ((input.len() as f64) * ratio).round() as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let src = i as f64 / ratio;
        let idx = src.floor() as usize;
        let frac = (src - src.floor()) as f32;
        let a = input.get(idx).copied().unwrap_or(0.0);
        // Clamp at the tail rather than wrapping to 0.0: a final sample of silence
        // is harmless, but it is also a discontinuity, and the end of a memo is
        // exactly where a trailing word lives.
        let b = input.get(idx + 1).copied().unwrap_or(a);
        out.push(a + (b - a) * frac);
    }
    out
}

/// Frame mono f32 samples as a 16-bit PCM WAV, in memory.
///
/// Hand-rolled rather than a crate because it is one 44-byte header and a cast, and
/// the alternative is another dependency whose only job is to write those 44 bytes.
pub fn to_wav_16bit_mono(pcm: &Pcm) -> Vec<u8> {
    let n = pcm.samples.len();
    let data_len = n * 2;
    let mut out = Vec::with_capacity(44 + data_len);

    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&((36 + data_len) as u32).to_le_bytes());
    out.extend_from_slice(b"WAVE");

    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes()); // PCM fmt chunk size
    out.extend_from_slice(&1u16.to_le_bytes()); // format = PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // channels = mono
    out.extend_from_slice(&pcm.sample_rate.to_le_bytes());
    out.extend_from_slice(&(pcm.sample_rate * 2).to_le_bytes()); // byte rate
    out.extend_from_slice(&2u16.to_le_bytes()); // block align
    out.extend_from_slice(&16u16.to_le_bytes()); // bits per sample

    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data_len as u32).to_le_bytes());
    for s in &pcm.samples {
        // Clamp before casting: symphonia can hand back values slightly outside
        // [-1, 1] on a loud stream, and `as i16` on an out-of-range f32 saturates
        // rather than wrapping — but relying on that is relying on a cast's edge
        // semantics to avoid a click.
        let clamped = s.clamp(-1.0, 1.0);
        out.extend_from_slice(&((clamped * 32767.0) as i16).to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v0_28_resample_halves_the_length_when_halving_the_rate() {
        let input: Vec<f32> = (0..1000).map(|i| i as f32 / 1000.0).collect();
        let out = resample_linear(&input, 32_000, 16_000);
        assert_eq!(out.len(), 500);
    }

    /// The assertion that matters: 44.1 kHz — what a phone actually records — must
    /// come out at whisper's rate with a proportionate number of samples. A decoder
    /// that returns the right *count* at the wrong rate is the silent-garbage case.
    #[test]
    fn v0_28_resample_from_44100_lands_on_whispers_rate_and_duration() {
        let one_second: Vec<f32> = vec![0.25; 44_100];
        let out = resample_linear(&one_second, 44_100, WHISPER_SAMPLE_RATE);
        assert_eq!(
            out.len(),
            WHISPER_SAMPLE_RATE as usize,
            "one second in must be one second out"
        );
        let pcm = Pcm {
            samples: out,
            sample_rate: WHISPER_SAMPLE_RATE,
        };
        assert!((pcm.duration_secs() - 1.0).abs() < 0.001);
    }

    #[test]
    fn v0_28_resample_is_identity_at_the_same_rate() {
        let input = vec![0.1, -0.2, 0.3];
        assert_eq!(
            resample_linear(&input, WHISPER_SAMPLE_RATE, WHISPER_SAMPLE_RATE),
            input
        );
    }

    #[test]
    fn v0_28_downmix_averages_channels_rather_than_taking_the_first() {
        // Left is silent, right carries the signal — the dead-channel case. Taking
        // channel 0 would transcribe silence and report success.
        let stereo = vec![0.0, 1.0, 0.0, 1.0];
        assert_eq!(downmix_to_mono(&stereo, 2), vec![0.5, 0.5]);
        assert_eq!(downmix_to_mono(&[0.5, 0.25], 1), vec![0.5, 0.25]);
    }

    #[test]
    fn v0_28_wav_header_declares_mono_16bit_at_the_decoded_rate() {
        let pcm = Pcm {
            samples: vec![0.0, 1.0, -1.0, 0.5],
            sample_rate: WHISPER_SAMPLE_RATE,
        };
        let wav = to_wav_16bit_mono(&pcm);

        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(u16::from_le_bytes([wav[20], wav[21]]), 1, "PCM format tag");
        assert_eq!(u16::from_le_bytes([wav[22], wav[23]]), 1, "mono");
        assert_eq!(
            u32::from_le_bytes([wav[24], wav[25], wav[26], wav[27]]),
            WHISPER_SAMPLE_RATE,
            "the header must declare whisper's rate, not the source's"
        );
        assert_eq!(u16::from_le_bytes([wav[34], wav[35]]), 16, "16-bit");
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(wav.len(), 44 + pcm.samples.len() * 2);
    }

    /// Full-scale and out-of-range input must not wrap to the opposite sign — a
    /// wrapped sample is an audible click, and a stream of them is noise whisper
    /// will happily transcribe as words.
    #[test]
    fn v0_28_wav_clamps_rather_than_wrapping() {
        let pcm = Pcm {
            samples: vec![1.0, -1.0, 2.5, -2.5],
            sample_rate: WHISPER_SAMPLE_RATE,
        };
        let wav = to_wav_16bit_mono(&pcm);
        let sample_at = |i: usize| {
            i16::from_le_bytes([wav[44 + i * 2], wav[44 + i * 2 + 1]])
        };
        assert_eq!(sample_at(0), 32767);
        assert_eq!(sample_at(1), -32767);
        assert_eq!(sample_at(2), 32767, "over-range must clamp positive");
        assert_eq!(sample_at(3), -32767, "over-range must clamp negative");
    }

    #[test]
    fn v0_28_empty_input_is_an_error_not_an_empty_transcript() {
        let err = decode_to_mono_16k(Vec::new(), Some("m4a")).unwrap_err();
        assert!(err.contains("empty"), "unexpected message: {err}");
    }

    /// Bytes that are not audio must be refused by name. The realistic source is an
    /// attachment whose mime type lied, and the failure has to be legible.
    #[test]
    fn v0_28_non_audio_bytes_fail_with_a_reason() {
        let err = decode_to_mono_16k(b"this is not an m4a file".to_vec(), Some("m4a"))
            .unwrap_err();
        assert!(
            err.contains("container") || err.contains("codec") || err.contains("track"),
            "the error must say what it could not understand, got: {err}"
        );
    }

    // ---- Real containers, not synthetic sample arrays -------------------------
    //
    // Everything above this line tests arithmetic on a `Vec<f32>` that a test built.
    // None of it ever ran symphonia's MP4 demuxer or its AAC decoder, so an `isomp4`
    // or `aac` feature dropped from Cargo.toml would pass the whole module while the
    // feature it exists for decoded nothing.
    //
    // Both fixtures are AAC-LC in MP4 at the exact profile, rate and bitrate the
    // phone's recorder writes — verified 2026-09-21 against six memos in the live
    // Vault, every one of them 16 kHz mono AAC-LC 64 kbps. They are generated tones
    // rather than speech because a fixture is committed forever and a voice memo is
    // not ours to commit. What that choice costs, and the one-off run against the
    // real memos that covers it, are both recorded in `user_test.md` § v0.28.
    const TONE_16K: &[u8] = include_bytes!("../../fixtures/audio/tone-16k-mono.m4a");
    const TONE_44K1: &[u8] = include_bytes!("../../fixtures/audio/tone-44k1-mono.m4a");

    /// The tone is 440 Hz at full scale. The expected levels are not guesses — both
    /// fixtures measure `max_volume: 0.0 dB, mean_volume: -3.5 dB` under ffmpeg's
    /// `volumedetect`, i.e. peak 1.0 and RMS ≈0.67, a sine's peak/√2.
    ///
    /// Checking the *level* and not merely the length is the point of this helper.
    /// The first cut of these fixtures was generated 17 dB quieter than intended, and
    /// the decoder read it as 0.0841 against ffmpeg's independently measured 0.0841 —
    /// agreement to three decimals, which is how it was established that the fixture
    /// was wrong and the decoder was right. A test that only counted samples could not
    /// have told those two apart, and that is precisely the confusion this whole
    /// module exists to prevent.
    /// The upper bound is deliberately above 1.0. A lossy transform codec does not
    /// reconstruct a clipped waveform inside the original range — both fixtures decode
    /// to a peak of about 1.027, overshooting full scale on ringing around the clip.
    /// That is not a decoder fault and must not be "corrected" by normalising here:
    /// it is the reason `to_wav_16bit_mono` clamps before casting to `i16`, and until
    /// this fixture existed that clamp was justified only by a sample array a test
    /// wrote by hand. Real audio reaches it.
    fn assert_is_the_tone(pcm: &Pcm, what: &str) {
        let peak = pcm.samples.iter().fold(0f32, |a, s| a.max(s.abs()));
        assert!(
            (0.9..=1.1).contains(&peak),
            "{what}: expected a full-scale tone (ffmpeg says 0.0 dB), got peak {peak}"
        );
        let rms = (pcm
            .samples
            .iter()
            .map(|s| f64::from(*s) * f64::from(*s))
            .sum::<f64>()
            / pcm.samples.len() as f64)
            .sqrt();
        assert!(
            rms > 0.5,
            "{what}: expected RMS near 0.67 (ffmpeg says -3.5 dB), got {rms}"
        );
    }

    #[test]
    fn v0_28_decodes_a_real_aac_lc_m4a_at_the_rate_the_phone_records() {
        let pcm = decode_to_mono_16k(TONE_16K.to_vec(), Some("m4a"))
            .expect("an AAC-LC m4a must decode");
        assert_eq!(pcm.sample_rate, WHISPER_SAMPLE_RATE);
        // AAC carries encoder delay and padding, so the decode is a little longer
        // than the 2.000s the container declares. Pin the window, not a bare "> 0".
        let secs = pcm.duration_secs();
        assert!(
            (1.9..=2.2).contains(&secs),
            "expected about 2s of audio, got {secs}"
        );
        assert_is_the_tone(&pcm, "16 kHz fixture");
    }

    #[test]
    fn v0_28_resamples_a_real_44k1_file_down_to_whispers_rate() {
        // No memo in the Vault is 44.1 kHz -- the phone already records at 16 kHz, so
        // `resample_linear` never fires on the files this feature was built for and
        // would otherwise ship having decoded nothing but arrays a test made up.
        // An imported recording is the case this covers.
        let pcm = decode_to_mono_16k(TONE_44K1.to_vec(), Some("m4a"))
            .expect("a 44.1 kHz AAC-LC m4a must decode");
        assert_eq!(
            pcm.sample_rate, WHISPER_SAMPLE_RATE,
            "the decoder must hand whisper its own rate, whatever it was given"
        );
        let secs = pcm.duration_secs();
        assert!(
            (1.9..=2.2).contains(&secs),
            "resampling must preserve duration, got {secs}"
        );
        // 44100 -> 16000 is a 2.75x reduction; the sample count must fall with it.
        assert!(
            pcm.samples.len() < 44_100,
            "got {} samples -- the resample did not run",
            pcm.samples.len()
        );
        assert_is_the_tone(&pcm, "44.1 kHz fixture");
    }

    #[test]
    fn v0_28_a_decoded_file_frames_as_a_wav_whisper_can_read() {
        let pcm = decode_to_mono_16k(TONE_16K.to_vec(), Some("m4a")).expect("decode");
        let wav = to_wav_16bit_mono(&pcm);
        // The same four fields ffprobe reports, read straight out of the header we
        // wrote, because this is the exact byte sequence that reaches /inference.
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        let channels = u16::from_le_bytes([wav[22], wav[23]]);
        let rate = u32::from_le_bytes([wav[24], wav[25], wav[26], wav[27]]);
        let bits = u16::from_le_bytes([wav[34], wav[35]]);
        assert_eq!(channels, 1);
        assert_eq!(rate, WHISPER_SAMPLE_RATE);
        assert_eq!(bits, 16);
        assert_eq!(
            wav.len(),
            44 + pcm.samples.len() * 2,
            "header plus one i16 per sample"
        );
    }
}
