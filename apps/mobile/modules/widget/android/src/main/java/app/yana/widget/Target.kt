package app.yana.widget

import android.content.Context

// Whom a "Tell Yana" widget gives its notes: an assistant, or a space (its main assistant). Kept as
// "assistant/<id>/<name>" or "space/<id>/<name>", as on the iPhone, with the name as it was when it was chosen. A widget
// without one gives them to whom the person chose in Yana's settings.
class Target(val space: Boolean, val id: String, val name: String) {
  companion object {
    fun of(kept: String?): Target? {
      val parts = kept?.split("/", limit = 3)?.takeIf { it.size == 3 } ?: return null
      return Target(parts[0] == "space", parts[1], parts[2])
    }

    private fun kept(context: Context) = context.getSharedPreferences("yana-tell", Context.MODE_PRIVATE)

    fun read(context: Context, widget: Int): String? = kept(context).getString("$widget", null)

    fun write(context: Context, widget: Int, to: String?) = kept(context).edit().putString("$widget", to).apply()

    fun forget(context: Context) = kept(context).edit().clear().apply()
  }
}
