package app.yana.widget

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

// The phone's sign-in at its server, the language and Yana's lock. The app keeps the sign-in with expo-secure-store,
// which only its JavaScript can read; this copy is encrypted in the same way, with a key that stays in Android's keystore.
// `person`: whose phone it is; an older server does not say.
data class Saved(
  val server: String, val secret: String, val language: String, val lock: Boolean, val person: String?,
) {
  companion object {
    private const val KEY = "yana.widget"
    private const val CIPHER = "AES/GCM/NoPadding"
    private const val IV = 12

    private fun file(context: Context) = File(context.noBackupFilesDir, "yana-widget")

    fun read(context: Context): Saved? = runCatching {
      val bytes = file(context).readBytes()
      val cipher = Cipher.getInstance(CIPHER)
      cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, IV))
      val saved = JSONObject(String(cipher.doFinal(bytes, IV, bytes.size - IV)))
      Saved(
        saved.getString("server"), saved.getString("secret"), saved.getString("language"), saved.getBoolean("lock"),
        saved.optString("person").ifEmpty { null })
    }.getOrNull()

    fun write(context: Context, saved: String?) {
      if (saved == null) {
        file(context).delete()
        Target.forget(context)
        return
      }
      val cipher = Cipher.getInstance(CIPHER)
      cipher.init(Cipher.ENCRYPT_MODE, key())
      file(context).writeBytes(cipher.iv + cipher.doFinal(saved.toByteArray()))
    }

    private fun key(): SecretKey {
      val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      (store.getKey(KEY, null) as? SecretKey)?.let { return it }
      val made = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
      made.init(
        KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .build())
      return made.generateKey()
    }
  }
}
