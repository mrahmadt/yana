package app.yana.widget

import android.content.Context
import android.util.Log
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import org.json.JSONObject

// What the person said to the phone. Its id lets the server know a note that it has already.
class SpokenNote(val text: String) {
  private val id = UUID.randomUUID().toString()
  private val at =
    SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC") }
      .format(Date())

  // POST /api/phone/capture (`PhoneCapture` in packages/contracts): the name of the assistant that got it. Null: not sent.
  fun send(context: Context): String? = runCatching {
    val saved = Saved.read(context) ?: return null
    val said = JSONObject().put("text", text)
    // An older server refuses what it does not know.
    if (saved.person != null) said.put("id", id).put("at", at)
    val connection = URL("${saved.server}/api/phone/capture").openConnection() as HttpURLConnection
    try {
      connection.connectTimeout = WAIT_MS
      connection.readTimeout = WAIT_MS
      connection.requestMethod = "POST"
      connection.doOutput = true
      connection.setRequestProperty("Authorization", "Bearer ${saved.secret}")
      connection.setRequestProperty("Content-Type", "application/json")
      connection.outputStream.use { it.write(said.toString().toByteArray()) }
      val status = connection.responseCode
      Log.i("TellYana", "Answer $status")
      if (status != 200) return null
      JSONObject(String(connection.inputStream.use { it.readBytes() })).getString("name")
    } finally {
      connection.disconnect()
    }
  }.getOrNull()

  private companion object {
    const val WAIT_MS = 10_000
  }
}
