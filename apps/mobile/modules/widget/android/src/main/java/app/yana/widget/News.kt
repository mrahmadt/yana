package app.yana.widget

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import org.json.JSONObject

// GET /api/phone/glance (`PhoneGlance` in packages/contracts).
class Chat(json: JSONObject) {
  val kind: String = json.getString("kind")
  val name = json.text("name")
  val group = json.text("group")
  val text: String = json.getString("text")
  val path: String = json.getString("path")
  val assistant = json.text("assistantId")
  val at: String = json.getString("at")
}

private fun JSONObject.text(key: String) = if (isNull(key)) null else getString(key)

// What the widgets show: the server's last answer, and how the last question ended.
class News(val status: Int, val at: Long, val waiting: Int?, val chats: List<Chat>, val pictures: Map<String, Bitmap>) {
  companion object {
    private const val SIDE = 132
    private const val WAIT_MS = 4_000

    private fun folder(context: Context) = File(context.cacheDir, "yana-widget")

    fun forget(context: Context) {
      folder(context).deleteRecursively()
    }

    // Null before the first question, and when the last one was to another server.
    fun kept(context: Context, server: String): News? = runCatching {
      val kept = JSONObject(File(folder(context), "news.json").readText())
      if (kept.getString("server") != server) return null
      val glance = kept.optJSONObject("glance")
      val chats = glance?.getJSONArray("chats")?.let { all -> List(all.length()) { Chat(all.getJSONObject(it)) } }
      val pictures = chats.orEmpty().mapNotNull { it.assistant }.distinct().mapNotNull { id ->
        BitmapFactory.decodeFile(File(folder(context), id).path)?.let { id to it }
      }
      News(kept.getInt("status"), kept.getLong("at"), glance?.getInt("waiting"), chats.orEmpty(), pictures.toMap())
    }.getOrNull()

    fun ask(context: Context, saved: Saved) {
      val folder = folder(context).apply { mkdirs() }
      val file = File(folder, "news.json")
      val (status, bytes) = get(saved, "glance")
      val glance = bytes?.let { runCatching { JSONObject(String(it)) }.getOrNull() }
      if (glance == null) {
        // The last answer stays, with its time, unless this phone may not see it any more.
        if (status == 401) folder.listFiles()?.forEach { it.delete() }
        val last = runCatching { JSONObject(file.readText()) }.getOrNull()
        val kept = last?.takeIf { it.optString("server") == saved.server } ?: JSONObject().put("at", now())
        file.writeText(kept.put("server", saved.server).put("status", if (status == 200) 0 else status).toString())
        return
      }
      val chats = glance.getJSONArray("chats")
      val ids = List(chats.length()) { Chat(chats.getJSONObject(it)).assistant }.filterNotNull().toSet()
      val threads = Executors.newFixedThreadPool(3)
      try {
        threads.invokeAll(ids.map { id ->
          Callable {
            val small = get(saved, "assistants/$id/picture").second?.let(::small)
            small?.let { File(folder, id).outputStream().use { out -> it.compress(Bitmap.CompressFormat.PNG, 100, out) } }
          }
        })
      } finally {
        threads.shutdown()
      }
      folder.listFiles()?.filter { it != file && it.name !in ids }?.forEach { it.delete() }
      val kept = JSONObject().put("server", saved.server).put("status", 200).put("at", now()).put("glance", glance)
      file.writeText(kept.toString())
    }

    private fun now() = System.currentTimeMillis()

    // 0: no answer.
    private fun get(saved: Saved, path: String): Pair<Int, ByteArray?> = runCatching {
      val connection = URL("${saved.server}/api/phone/$path").openConnection() as HttpURLConnection
      try {
        connection.connectTimeout = WAIT_MS
        connection.readTimeout = WAIT_MS
        connection.useCaches = false
        connection.setRequestProperty("Authorization", "Bearer ${saved.secret}")
        val status = connection.responseCode
        status to if (status == 200) connection.inputStream.use { it.readBytes() } else null
      } finally {
        connection.disconnect()
      }
    }.getOrDefault(0 to null)

    // A person's photo may be large.
    private fun small(bytes: ByteArray): Bitmap? {
      val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, size)
      val times = maxOf(1, minOf(size.outWidth, size.outHeight) / SIDE)
      return BitmapFactory.decodeByteArray(
        bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = Integer.highestOneBit(times) })
    }
  }
}
