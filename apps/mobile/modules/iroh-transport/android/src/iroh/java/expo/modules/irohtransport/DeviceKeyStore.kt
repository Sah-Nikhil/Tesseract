package expo.modules.irohtransport

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * v0.32 plan D9: the phone's Device Key.
 *
 * The key itself is 32 random bytes (an Ed25519 secret; any 32 bytes are one). It is
 * stored as an AES-GCM blob in app-private, never-backed-up storage
 * (`noBackupFilesDir`), wrapped by a non-exportable AES key that lives in the Android
 * Keystore. The wrapping key needs no user authentication, because the headless share
 * task has to dial the desktop with the screen locked. The plain secret exists only in
 * this process's memory, long enough to hand it to the Rust library; it never reaches
 * JS.
 *
 * Uninstalling or clearing the app's data deletes both the blob and the Keystore entry:
 * the phone gets a new key and must pair again.
 */
internal object DeviceKeyStore {
  private const val TAG = "TesseractIroh"
  private const val KEYSTORE = "AndroidKeyStore"
  private const val WRAP_ALIAS = "tesseract.iroh.device-key-wrap"
  private const val FILE_NAME = "iroh-device-key.bin"
  private const val TRANSFORMATION = "AES/GCM/NoPadding"

  /** Blob layout: `[version][iv length][iv][ciphertext + 16-byte tag]`. */
  private const val VERSION: Byte = 1
  private const val IV_BYTES = 12
  private const val TAG_BITS = 128
  private const val SECRET_BYTES = 32
  private const val BLOB_BYTES = 2 + IV_BYTES + SECRET_BYTES + TAG_BITS / 8

  /** Binds the ciphertext to this layout, so a blob of another version can't be read as this one. */
  private val AAD = "tesseract-device-key-v1".toByteArray(Charsets.US_ASCII)

  /**
   * The Device Key's 32 secret bytes, created and stored on first use. The caller zeroes
   * the returned array once the Rust library has its copy.
   *
   * A blob this phone can no longer read (its Keystore entry is gone, or the bytes were
   * damaged) is renamed aside, not deleted, and a new key is created: the desktop then
   * refuses the new key and the app asks the user to pair again, exactly as after
   * clearing the app's data. A Keystore that fails for any other reason is reported
   * instead, so a passing fault never costs the pairing.
   *
   * Blocking (Keystore and file I/O): call it off the main and JS threads.
   */
  @Synchronized
  fun loadOrCreate(context: Context): ByteArray {
    val file = File(context.noBackupFilesDir, FILE_NAME)
    if (file.exists()) {
      when (val read = read(file)) {
        is Read.Ok -> return read.secret
        is Read.Unreadable -> {
          val aside = File(file.parentFile, "$FILE_NAME.unreadable-${System.currentTimeMillis()}")
          val moved = file.renameTo(aside)
          Log.w(
            TAG,
            "device key unreadable (${read.why}); " +
              (if (moved) "kept as ${aside.name}" else "could not move it aside") +
              ". Creating a new key: this phone must pair again."
          )
          if (!moved) throw IllegalStateException("the unreadable device key could not be moved aside")
        }
      }
    }
    val secret = ByteArray(SECRET_BYTES).also { SecureRandom().nextBytes(it) }
    try {
      writeAtomically(file, wrap(secret))
    } catch (e: Exception) {
      secret.fill(0)
      throw e
    }
    Log.i(TAG, "device key created")
    return secret
  }

  private sealed class Read {
    class Ok(val secret: ByteArray) : Read()
    class Unreadable(val why: String) : Read()
  }

  private fun read(file: File): Read {
    val blob = file.readBytes()
    if (blob.size != BLOB_BYTES || blob[0] != VERSION || blob[1].toInt() != IV_BYTES) {
      return Read.Unreadable("unexpected blob layout (${blob.size} bytes)")
    }
    // A missing wrapping key means the Keystore was reset under the blob: no way back.
    val key = existingWrappingKey() ?: return Read.Unreadable("its Keystore key is gone")
    return try {
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, blob, 2, IV_BYTES))
      cipher.updateAAD(AAD)
      val secret = cipher.doFinal(blob, 2 + IV_BYTES, blob.size - 2 - IV_BYTES)
      if (secret.size != SECRET_BYTES) {
        secret.fill(0)
        Read.Unreadable("decrypted to ${secret.size} bytes")
      } else {
        Read.Ok(secret)
      }
    } catch (e: AEADBadTagException) {
      // Another wrapping key than the one it was sealed with, or damaged bytes.
      Read.Unreadable("authentication tag mismatch")
    }
  }

  private fun wrap(secret: ByteArray): ByteArray {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    // The Keystore picks the IV (randomized encryption is required on the key).
    cipher.init(Cipher.ENCRYPT_MODE, wrappingKey())
    cipher.updateAAD(AAD)
    val iv = cipher.iv
    check(iv.size == IV_BYTES) { "unexpected GCM IV length ${iv.size}" }
    val sealed = cipher.doFinal(secret)
    return byteArrayOf(VERSION, IV_BYTES.toByte()) + iv + sealed
  }

  private fun existingWrappingKey(): SecretKey? {
    val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    return keyStore.getKey(WRAP_ALIAS, null) as? SecretKey
  }

  private fun wrappingKey(): SecretKey {
    existingWrappingKey()?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    generator.init(
      KeyGenParameterSpec.Builder(
        WRAP_ALIAS,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
      )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .setRandomizedEncryptionRequired(true)
        .setUserAuthenticationRequired(false)
        .build()
    )
    return generator.generateKey()
  }

  /** Write to a temporary file beside `file`, then rename over it: never half a key. */
  private fun writeAtomically(file: File, bytes: ByteArray) {
    file.parentFile?.mkdirs()
    val tmp = File(file.parentFile, "$FILE_NAME.tmp")
    tmp.outputStream().use { out ->
      out.write(bytes)
      out.fd.sync()
    }
    if (!tmp.renameTo(file)) {
      tmp.delete()
      throw IllegalStateException("could not store the device key")
    }
  }
}
