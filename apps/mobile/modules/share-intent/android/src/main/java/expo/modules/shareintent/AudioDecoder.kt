package expo.modules.shareintent

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToInt

/**
 * v0.31: a shared voice note into the WAV Whisper takes, 16 kHz mono 16-bit PCM (what
 * `useMemoRecorder.ts` records). Android's own decoders do the work, so anything the
 * phone can play decodes here with no library added: Opus in Ogg from WhatsApp, AAC in
 * an m4a, MP3.
 *
 * The desktop cannot be the fallback for Opus (its symphonia is built with isomp4 and
 * aac only), so a failure here is the memo's final word and must say why.
 */
internal object AudioDecoder {
  private const val OUT_RATE = 16_000
  private const val TIMEOUT_US = 10_000L
  private const val HEADER_BYTES = 44

  /** Returns the decoded length in milliseconds. [dest] appears only when complete. */
  fun decodeToWav(src: File, dest: File): Long {
    if (!src.isFile) throw IOException("The shared audio file is no longer on this device.")
    val tmp = File(dest.parentFile, "${dest.name}.tmp")
    val extractor = MediaExtractor()
    var codec: MediaCodec? = null
    try {
      extractor.setDataSource(src.absolutePath)
      val track = (0 until extractor.trackCount).firstOrNull {
        extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
      } ?: throw IOException("This file has no audio in it.")
      extractor.selectTrack(track)
      val format = extractor.getTrackFormat(track)
      val mime = format.getString(MediaFormat.KEY_MIME) ?: "unknown"

      val decoder = try {
        MediaCodec.createDecoderByType(mime)
      } catch (e: Exception) {
        throw IOException("This phone can't decode $mime audio.")
      }
      codec = decoder
      decoder.configure(format, null, null, 0)
      decoder.start()

      var channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT).coerceAtLeast(1)
      var floatPcm = false
      var resampler = Resampler(format.getInteger(MediaFormat.KEY_SAMPLE_RATE), OUT_RATE)
      var sawOutput = false

      dest.parentFile?.mkdirs()
      val pcm = PcmWriter(FileOutputStream(tmp))
      pcm.use {
        pcm.skip(HEADER_BYTES)
        val info = MediaCodec.BufferInfo()
        var inputDone = false
        var outputDone = false
        while (!outputDone) {
          if (!inputDone) {
            val inIndex = decoder.dequeueInputBuffer(TIMEOUT_US)
            if (inIndex >= 0) {
              val input = decoder.getInputBuffer(inIndex) ?: throw IOException("The audio decoder gave no buffer.")
              val size = extractor.readSampleData(input, 0)
              if (size < 0) {
                decoder.queueInputBuffer(inIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                inputDone = true
              } else {
                decoder.queueInputBuffer(inIndex, 0, size, extractor.sampleTime, 0)
                extractor.advance()
              }
            }
          }

          val outIndex = decoder.dequeueOutputBuffer(info, TIMEOUT_US)
          if (outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
            // The real rate and layout: Opus always decodes at 48 kHz whatever the
            // container says, so the input format's numbers cannot be trusted.
            val out = decoder.outputFormat
            channels = out.getInteger(MediaFormat.KEY_CHANNEL_COUNT).coerceAtLeast(1)
            floatPcm = out.containsKey(MediaFormat.KEY_PCM_ENCODING) &&
              out.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT
            if (!sawOutput) resampler = Resampler(out.getInteger(MediaFormat.KEY_SAMPLE_RATE), OUT_RATE)
          } else if (outIndex >= 0) {
            if (info.size > 0) {
              sawOutput = true
              val buf = decoder.getOutputBuffer(outIndex) ?: throw IOException("The audio decoder gave no output.")
              buf.position(info.offset)
              buf.limit(info.offset + info.size)
              downmix(buf.slice().order(ByteOrder.LITTLE_ENDIAN), channels, floatPcm) { resampler.push(it, pcm) }
            }
            decoder.releaseOutputBuffer(outIndex, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
          }
        }
        resampler.finish(pcm)
      }

      val samples = pcm.samples
      if (samples == 0L) throw IOException("This file decoded to silence: no audio samples.")
      RandomAccessFile(tmp, "rw").use { it.write(wavHeader(samples)) }
      if (dest.exists()) dest.delete()
      if (!tmp.renameTo(dest)) throw IOException("Could not save the decoded audio.")
      return samples * 1000L / OUT_RATE
    } finally {
      try {
        codec?.stop()
      } catch (_: Exception) {
      }
      codec?.release()
      extractor.release()
      if (tmp.exists()) tmp.delete()
    }
  }

  private inline fun downmix(buf: ByteBuffer, channels: Int, float: Boolean, emit: (Float) -> Unit) {
    if (float) {
      val f = buf.asFloatBuffer()
      while (f.remaining() >= channels) {
        var sum = 0f
        repeat(channels) { sum += f.get() }
        emit(sum / channels)
      }
    } else {
      val s = buf.asShortBuffer()
      while (s.remaining() >= channels) {
        var sum = 0f
        repeat(channels) { sum += s.get() / 32768f }
        emit(sum / channels)
      }
    }
  }

  internal fun wavHeader(samples: Long): ByteArray {
    val dataBytes = (samples * 2).toInt()
    return ByteBuffer.allocate(HEADER_BYTES).order(ByteOrder.LITTLE_ENDIAN).apply {
      put("RIFF".toByteArray(Charsets.US_ASCII))
      putInt(36 + dataBytes)
      put("WAVE".toByteArray(Charsets.US_ASCII))
      put("fmt ".toByteArray(Charsets.US_ASCII))
      putInt(16) // fmt chunk size
      putShort(1) // PCM
      putShort(1) // mono
      putInt(OUT_RATE)
      putInt(OUT_RATE * 2) // byte rate
      putShort(2) // block align
      putShort(16) // bits per sample
      put("data".toByteArray(Charsets.US_ASCII))
      putInt(dataBytes)
    }.array()
  }
}

/**
 * Mono float samples in, 16 kHz out. Downsampling (48 kHz Opus, 44.1 kHz AAC) averages
 * each output sample's window of input samples, which is also the low-pass that keeps
 * content above 8 kHz from folding back into the speech band. Upsampling (8 kHz AMR)
 * interpolates linearly.
 */
internal class Resampler(private val inRate: Int, private val outRate: Int) {
  private val step = inRate.toDouble() / outRate
  private val averaging = inRate > outRate

  // Averaging: input samples seen, and where the current output window ends.
  private var seen = 0L
  private var boundary = step
  private var acc = 0.0
  private var count = 0

  // Interpolating: the previous input sample and the next output's position.
  private var prev = 0f
  private var nextPos = 0.0

  fun push(sample: Float, out: PcmWriter) {
    if (averaging) {
      acc += sample
      count++
      seen++
      // step > 1, so one input sample closes at most one window.
      if (seen >= boundary) {
        out.write((acc / count).toFloat())
        acc = 0.0
        count = 0
        boundary += step
      }
    } else {
      val i = seen.toDouble()
      while (nextPos <= i) {
        val t = (nextPos - (i - 1)).toFloat()
        out.write(if (seen == 0L) sample else prev + (sample - prev) * t)
        nextPos += step
      }
      prev = sample
      seen++
    }
  }

  fun finish(out: PcmWriter) {
    if (averaging && count > 0) out.write((acc / count).toFloat())
  }
}

/** 16-bit little-endian PCM through a 64 KB buffer: a 30-minute memo is ~29 million
 *  samples, too many for a write call each. */
internal class PcmWriter(private val out: OutputStream) : AutoCloseable {
  private val buf = ByteArray(1 shl 16)
  private var n = 0
  var samples = 0L
    private set

  fun skip(bytes: Int) {
    flush()
    out.write(ByteArray(bytes))
  }

  fun write(v: Float) {
    if (n + 2 > buf.size) flush()
    val s = (v.coerceIn(-1f, 1f) * 32767f).roundToInt()
    buf[n++] = (s and 0xff).toByte()
    buf[n++] = ((s shr 8) and 0xff).toByte()
    samples++
  }

  private fun flush() {
    if (n > 0) out.write(buf, 0, n)
    n = 0
  }

  override fun close() {
    flush()
    out.close()
  }
}
