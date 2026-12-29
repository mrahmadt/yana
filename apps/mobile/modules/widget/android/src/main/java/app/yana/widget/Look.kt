package app.yana.widget

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import org.json.JSONObject

internal const val REGULAR = 400
internal const val MEDIUM = 500
internal const val SEMIBOLD = 600
internal const val EXTRABOLD = 800

// How the widgets and the sheet look, from what plugins/widget.ts writes: the texts of each language, the fonts, and the
// colors and sizes of packages/design.
object Look {
  private val faces = mutableMapOf<String, Typeface>()
  private var file: JSONObject? = null

  // Yana's, or the phone's before the first sign-in.
  fun language(context: Context, saved: Saved?): String =
    saved?.language ?: context.resources.configuration.locales[0].language.takeIf { it in words(context) } ?: "en"

  fun words(context: Context): Map<String, JSONObject> =
    read(context).getJSONObject("words").let { all -> all.keys().asSequence().associateWith(all::getJSONObject) }

  fun color(context: Context, dark: Boolean, name: String) =
    Color.parseColor(read(context).getJSONObject("colors").getJSONObject(if (dark) "dark" else "light").getString(name))

  fun size(context: Context, name: String) = read(context).getJSONObject("sizes").getDouble(name).toFloat()

  // With its variation: the Latin fonts hold all their weights in one file.
  fun face(context: Context, weight: Int, arabic: Boolean, figure: Boolean = false): Pair<Typeface, String?> {
    val name = when {
      arabic -> "IBMPlexSansArabic-${mapOf(SEMIBOLD to "SemiBold", MEDIUM to "Medium")[weight] ?: "Regular"}.ttf"
      figure -> "Gabarito-VF.ttf"
      else -> "RethinkSans-VF.ttf"
    }
    return synchronized(faces) { faces.getOrPut(name) { Typeface.createFromAsset(context.assets, "yana-widget/$name") } } to
      if (arabic) null else "'wght' $weight"
  }

  fun kite(context: Context, dark: Boolean): Bitmap =
    context.assets.open("yana-widget/kite-${if (dark) "dark" else "light"}.png").use(BitmapFactory::decodeStream)

  private fun read(context: Context): JSONObject =
    file ?: JSONObject(context.assets.open("yana-widget/widget.json").use { String(it.readBytes()) }).also { file = it }
}
