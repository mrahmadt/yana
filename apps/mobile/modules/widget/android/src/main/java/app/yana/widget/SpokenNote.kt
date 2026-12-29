package app.yana.widget

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import org.json.JSONObject

// What the person said to the phone. Its id lets the server know a note that it has already.
// `server` and `person`: whose it is; it goes to no other account. `to`: whom its widget names (Target.kt).
class SpokenNote(
  val id: String, val text: String, val at: Long, val server: String, val person: String?, private val to: String?,
) {
  fun kept(): String =
    JSONObject().put("id", id).put("text", text).put("at", at).put("server", server).put("person", person).put("to", to)
      .toString()

  // `PhoneCapture` in packages/contracts.
  fun body(): String {
    val said = JSONObject().put("text", text)
    Target.of(to)?.let { said.put(if (it.space) "spaceId" else "assistantId", it.id) }
    // An older server refuses what it does not know.
    if (person != null) said.put("id", id).put("at", utc().format(Date(at)))
    return said.toString()
  }

  companion object {
    fun of(text: String, saved: Saved?, to: String?) =
      SpokenNote(UUID.randomUUID().toString(), text, System.currentTimeMillis(), saved?.server.orEmpty(), saved?.person, to)

    fun read(kept: String) = JSONObject(kept).run {
      SpokenNote(
        getString("id"), getString("text"), getLong("at"), getString("server"), optString("person").ifEmpty { null },
        optString("to").ifEmpty { null })
    }

    private fun utc() =
      SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC") }
  }
}
