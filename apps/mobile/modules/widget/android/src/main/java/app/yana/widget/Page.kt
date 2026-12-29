package app.yana.widget

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.os.Build
import android.text.Layout
import android.text.StaticLayout
import android.text.TextDirectionHeuristics
import android.text.TextPaint
import android.text.TextUtils
import android.text.format.DateFormat
import android.text.format.DateUtils
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

// The margin inside, also in plugins/widget/android/layout.xml, as is a row's and a kite's place.
private const val PAD = 16f
private const val ROWS_PAD = 10f
private const val ROW = 40f
private const val KITE = 34f
private const val KITE_GAP = 5f
private const val MIC = 64f

// One widget at one size, in Yana's language. Sizes are in dp.
class Page(
  private val context: Context,
  private val design: Design,
  saved: Saved?,
  private val news: News?,
  private val width: Float,
  private val height: Float,
  // Whom a "Tell Yana" widget names.
  private val to: Target? = null,
) {
  private val density = context.resources.displayMetrics.density
  private val language = Look.language(context, saved)
  private val texts = Look.words(context).getValue(language)
  private val signedOut = saved == null || news?.status == 401
  private val waiting = news?.waiting ?: 0
  private val locked = saved?.lock == true
  private val medium = width >= 250
  private val stale = news != null && news.status != 200
  // How many rows of the list a low widget has room for.
  val slots = ((height - 2 * ROWS_PAD) / ROW).toInt().coerceIn(1, 3)
  private val chats = if (signedOut || waiting == 0) emptyList() else news?.chats.orEmpty()

  val rtl = language == "ar"
  val newest = chats.firstOrNull()
  val rows = if (design == Design.LIST && medium && !locked) chats.take(slots) else emptyList()
  val kites = if (split) chats else emptyList()

  // With Yana's lock on, no names. A name keeps its own direction, between two invisible marks.
  private val named get() = to?.takeIf { !locked }
  private val tellWord get() =
    named?.takeIf { !it.space }?.let { word("capture_tellName", "name" to "\u2068${it.name}\u2069") } ?: word("capture_tell")
  private val tellSpace get() = named?.takeIf { it.space }?.name

  private val split get() = design == Design.COUNT && medium && waiting > 1 && !locked && chats.isNotEmpty()

  // For a screen reader, as the picture has no text.
  val spoken: String
    get() {
      if (design == Design.TELL) return listOfNotNull(tellWord, tellSpace).joinToString(". ")
      val (title, text) = notice() ?: return listOfNotNull(
        counted("waiting", waiting),
        when {
          locked -> word("locked")
          rows.isEmpty() && (design != Design.COUNT || medium) -> newest?.let(::spoken)
          else -> null
        },
      ).joinToString(". ")
      return "$title. $text"
    }

  fun spoken(chat: Chat) = "${title(chat)}. ${said(chat)}. ${time(chat.at)}"

  fun title(chat: Chat) = chat.group ?: chat.name ?: word("someone")

  private fun said(chat: Chat) = chat.text.ifEmpty { word("${chat.kind.replace('-', '_')}_text") }

  // A widget without a chat to show.
  private fun notice(): Pair<String, String>? = when {
    signedOut -> "Yana" to word("signIn")
    // Before the first answer.
    news == null -> "Yana" to ""
    news.status == 404 -> "Yana" to word("oldServer")
    news.waiting == null -> "Yana" to word("unreachable")
    waiting == 0 -> word("quiet") to word("updated", "time" to time(news.at))
    // Its message is gone, but Yana still marks the chat.
    chats.isEmpty() && design != Design.COUNT -> counted("waiting", waiting) to word("locked")
    else -> null
  }

  private lateinit var canvas: Canvas
  private var dark = false

  fun draw(dark: Boolean): Bitmap {
    this.dark = dark
    val bitmap = Bitmap.createBitmap(px(width).coerceAtLeast(1), px(height).coerceAtLeast(1), Bitmap.Config.ARGB_8888)
    canvas = Canvas(bitmap)
    val radius =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
        context.resources.getDimension(android.R.dimen.system_app_widget_background_radius)
      else PAD * density
    canvas.drawRoundRect(
      0f, 0f, bitmap.width.toFloat(), bitmap.height.toFloat(), radius, radius, paint(color("canvas")))
    if (design == Design.TELL) return bitmap.also { tell() }
    val notice = notice()
    val foot = if (stale && news != null) word("updated", "time" to time(news.at)) else null
    val first = newest
    when {
      notice != null -> notice(notice.first, notice.second)
      design == Design.COUNT && !medium || first == null -> number(foot)
      locked -> locked(foot)
      design == Design.LIST -> chats.take(slots).forEachIndexed(::row)
      split -> {
        number(foot)
        fill(PAD + 128, PAD, 1f, height - 2 * PAD, color("line"))
        message(first, PAD + 143, 24f, 14f, null)
      }
      else -> message(first, PAD, if (medium) KITE else 28f, if (medium) 16f else 14f, foot ?: counted("waiting", waiting))
    }
    return bitmap
  }

  // The whole widget is one button (Widgets.kt).
  private fun tell() {
    val round = minOf(MIC, height - 2 * PAD - 28)
    // The kite leaves first when the widget is narrow.
    if (width >= 2 * PAD + MIC + 44) yana(PAD, PAD, 36f)
    val place = place(width - PAD - round, PAD, round, round)
    canvas.drawOval(place, paint(color("action")))
    context.getDrawable(R.drawable.yana_mic)!!.mutate().apply {
      setTint(color("onAction"))
      val edge = place.width() * 0.28f
      setBounds(
        (place.left + edge).toInt(), (place.top + edge).toInt(), (place.right - edge).toInt(), (place.bottom - edge).toInt())
      draw(canvas)
    }
    val title = text(tellWord, 16f, SEMIBOLD, "ink", width - 2 * PAD, 1)
    val under = tellSpace?.let { text(it, 12f, REGULAR, "muted", width - 2 * PAD, 1) }
    val low = under?.dp ?: 0f
    put(title, PAD, height - PAD - low - title.dp)
    under?.let { put(it, PAD, height - PAD - low) }
  }

  private fun notice(title: String, text: String) {
    yana(PAD, PAD, 44f)
    bottom(title, text)
  }

  private fun locked(foot: String?) {
    kites(PAD)
    bottom(counted("waiting", waiting), foot ?: word("locked"))
  }

  private fun bottom(title: String, text: String) {
    val line = text(text, 12f, REGULAR, "muted", width - 2 * PAD, 3)
    val top = text(title, 16f, SEMIBOLD, "ink", width - 2 * PAD, 1)
    put(line, PAD, height - PAD - line.dp)
    put(top, PAD, height - PAD - line.dp - 2 - top.dp)
  }

  private fun message(chat: Chat, start: Float, kite: Float, size: Float, foot: String?) {
    val room = width - PAD - start
    val time = text(time(chat.at), 12f, REGULAR, "muted", room, 1)
    val name = text(title(chat), 15f, SEMIBOLD, "ink", room - kite - 16 - time.wide, 1)
    kite(chat, start, PAD, kite)
    put(name, start + kite + 8, PAD + (kite - name.dp) / 2)
    put(time, width - PAD - time.wide, PAD + (kite - time.dp) / 2)
    val top = PAD + kite + 5
    // In a low widget the message comes first.
    val end = foot?.let { text(it, 12.5f, MEDIUM, "ink", room, 1) }?.takeIf { height - PAD - it.dp - top > 2 * size }
    end?.let { put(it, start, height - PAD - it.dp) }
    said(chat, size, "ink", room, start, top, height - PAD - (end?.let { it.dp + 4 } ?: 0f) - top)
  }

  // A message in its own direction, which may not be the one of Yana's language.
  private fun said(chat: Chat, size: Float, ink: String, room: Float, start: Float, top: Float, tall: Float) {
    val words = said(chat)
    val arabic = isArabic(words)
    val line = text(words, size, REGULAR, ink, room, 1, arabic).dp
    val lines = (tall / line).toInt()
    if (lines == 0) return
    val text = text(words, size, REGULAR, ink, room, lines, arabic)
    put(text, if (arabic == rtl) start else start + room - text.wide, top)
  }

  private fun row(index: Int, chat: Chat) {
    val tall = (height - 2 * ROWS_PAD) / slots
    val kite = minOf(if (medium) KITE else 30f, tall - 4)
    val start = PAD + kite + 10
    val time = if (medium) text(time(chat.at), 12f, REGULAR, "muted", width, 1) else null
    val name =
      text(title(chat), if (medium) 15f else 14f, SEMIBOLD, "ink", width - PAD - start - (time?.let { it.wide + 8 } ?: 0f), 1)
    val line = text(said(chat), 12f, REGULAR, "muted", width - PAD - start, 1, isArabic(said(chat))).dp
    val middle = ROWS_PAD + tall * index + tall / 2
    val top = middle - (name.dp + line) / 2
    kite(chat, PAD, middle - kite / 2, kite)
    put(name, start, top)
    time?.let { put(it, width - PAD - it.wide, top + (name.dp - it.dp) / 2) }
    said(chat, 12f, "muted", width - PAD - start, start, top + name.dp, line)
  }

  private fun number(foot: String?) {
    val room = if (split) 114f else width - 2 * PAD
    val label = text(counted("label", waiting), 14f, MEDIUM, "ink", room, 1)
    val end = foot?.let { text(it, 12f, REGULAR, "muted", room, 1) }
    // The kites leave first when the widget is low.
    val below = label.dp + (end?.dp ?: 0f)
    val withKites = height - 2 * PAD - below - KITE - 6 >= 36
    val tall = minOf(54f, height - 2 * PAD - below - if (withKites) KITE + 6 else 0f)
    val figure = text(if (waiting > 99) "99+" else "$waiting", 56f * tall / 54, EXTRABOLD, "ink", room, 1, figure = true)
    put(figure, PAD, PAD + (tall - figure.dp) / 2)
    put(label, PAD, PAD + tall)
    end?.let { put(it, PAD, PAD + tall + label.dp) }
    if (withKites) kites(height - PAD - KITE)
  }

  private fun kites(top: Float) =
    chats.forEachIndexed { index, chat -> kite(chat, PAD + index * (KITE + KITE_GAP), top, KITE) }

  private fun kite(chat: Chat, start: Float, top: Float, size: Float) {
    val picture = news?.pictures?.get(chat.assistant) ?: return yana(start, top, size)
    val place = place(start, top, size, size)
    val side = minOf(picture.width, picture.height)
    val (left, up) = (picture.width - side) / 2 to (picture.height - side) / 2
    canvas.save()
    canvas.clipPath(Path().apply { addRoundRect(place, size * 0.22f * density, size * 0.22f * density, Path.Direction.CW) })
    canvas.drawBitmap(picture, Rect(left, up, left + side, up + side), place, smooth)
    canvas.restore()
  }

  private fun yana(start: Float, top: Float, size: Float) {
    val kite = Look.kite(context, dark)
    val scale = size / maxOf(kite.width, kite.height)
    canvas.drawBitmap(kite, null, place(start, top, kite.width * scale, kite.height * scale), smooth)
  }

  private fun fill(start: Float, top: Float, wide: Float, tall: Float, color: Int) =
    canvas.drawRect(place(start, top, wide, tall), paint(color))

  // From the side where Yana's language begins.
  private fun place(start: Float, top: Float, wide: Float, tall: Float): RectF {
    val left = if (rtl) width - start - wide else start
    return RectF(left * density, top * density, (left + wide) * density, (top + tall) * density)
  }

  private fun put(text: StaticLayout, start: Float, top: Float) {
    val place = place(start, top, text.width / density, text.dp)
    canvas.save()
    canvas.translate(place.left, place.top)
    text.draw(canvas)
    canvas.restore()
  }

  private val StaticLayout.dp get() = height / density
  private val StaticLayout.wide get() = width / density

  private fun text(
    text: String, size: Float, weight: Int, ink: String, room: Float, lines: Int, arabic: Boolean = rtl,
    figure: Boolean = false,
  ): StaticLayout {
    val paint = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG)
    paint.color = color(ink)
    paint.textSize = size * density
    val (face, variation) = Look.face(context, weight, arabic && !figure, figure)
    paint.typeface = face
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) paint.fontVariationSettings = variation
    val most = px(room).coerceAtLeast(1)
    // As wide as a single line is, so that it can be put at either side.
    val wide = if (lines == 1) minOf(most, Math.ceil(paint.measureText(text).toDouble()).toInt() + 1) else most
    return StaticLayout.Builder.obtain(text, 0, text.length, paint, wide)
      .setAlignment(Layout.Alignment.ALIGN_NORMAL)
      .setTextDirection(if (arabic) TextDirectionHeuristics.RTL else TextDirectionHeuristics.LTR)
      .setIncludePad(false)
      .setMaxLines(lines)
      .setEllipsize(TextUtils.TruncateAt.END)
      .build()
  }

  private fun px(dp: Float) = Math.round(dp * density)

  private fun paint(color: Int) = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color }

  private fun color(name: String) = Look.color(context, dark, name)

  private fun word(key: String, vararg values: Pair<String, String>) =
    values.fold(texts.getString(key)) { text, (name, value) -> text.replace("{{$name}}", value) }

  // The plural forms of docs/translating.md. Spanish has its third one only for millions.
  private fun counted(key: String, count: Int): String {
    val form = when {
      language != "ar" -> if (count == 1) "one" else "other"
      count <= 2 -> listOf("zero", "one", "two")[count]
      count % 100 in 3..10 -> "few"
      count % 100 in 11..99 -> "many"
      else -> "other"
    }
    return word("${key}_$form", "count" to "$count")
  }

  private fun time(at: String): String {
    val form = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC") }
    return runCatching { form.parse(at) }.getOrNull()?.let { time(it.time) } ?: ""
  }

  // The day, once it is not today; with the phone's own 12 or 24 hours, and digits as Yana writes them.
  private fun time(at: Long): String {
    val region = context.resources.configuration.locales[0].country
    val locale =
      Locale.Builder().setLanguage(language).setRegion(region).setUnicodeLocaleKeyword("nu", "latn").build()
    val parts = if (!DateUtils.isToday(at)) "dMMM" else if (DateFormat.is24HourFormat(context)) "Hm" else "hma"
    return SimpleDateFormat(DateFormat.getBestDateTimePattern(locale, parts), locale).format(Date(at))
  }

  private companion object {
    val smooth = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

    // By its first letter.
    fun isArabic(text: String) = text.firstOrNull(Char::isLetter)?.let { it.code in 0x600..0x6FF } ?: false
  }
}
