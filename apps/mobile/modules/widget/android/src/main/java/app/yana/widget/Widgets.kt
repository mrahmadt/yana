package app.yana.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

// Yana's widgets, as on the iPhone (plugins/widget/YanaWidget.swift): what is newest in the chats that wait for the
// person, from their own server; and "Tell Yana", a button that listens (TellActivity.kt). Drawn as pictures, since
// Android gives a widget's own text no font of the app.
enum class Design { NEWEST, LIST, COUNT, TELL }

class NewestWidget : YanaWidget()

class ListWidget : YanaWidget()

class CountWidget : YanaWidget()

class TellWidget : YanaWidget() {
  override fun onDeleted(context: Context, ids: IntArray) = ids.forEach { Target.write(context, it, null) }
}

abstract class YanaWidget : AppWidgetProvider() {
  // Placed, and every half hour (plugins/widget/android/provider.xml).
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) =
    later { Widgets.refresh(context, false) }

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) =
    later { Widgets.draw(context) }

  // Android stops an app whose receiver takes more than ten seconds.
  private fun later(work: () -> Unit) {
    val pending = goAsync()
    val done = worker.submit(work)
    waiter.execute {
      runCatching { done.get(8, TimeUnit.SECONDS) }
      pending.finish()
    }
  }

  private companion object {
    val worker = Executors.newSingleThreadExecutor()
    val waiter = Executors.newCachedThreadPool()
  }
}

object Widgets {
  // The kinds are updated together: one question is enough.
  private const val FRESH_MS = 10_000
  private val kinds =
    mapOf(
      Design.NEWEST to NewestWidget::class.java,
      Design.LIST to ListWidget::class.java,
      Design.COUNT to CountWidget::class.java,
      Design.TELL to TellWidget::class.java,
    )

  // `changed`: something is new, however short ago they asked.
  @Synchronized
  fun refresh(context: Context, changed: Boolean) {
    val saved = Saved.read(context)
    // Also when no widget is left: nothing of an account stays after signing out.
    if (saved == null) News.forget(context)
    if (placed(context).values.all { it.isEmpty() }) return
    if (saved != null && placed(context).any { (design, ids) -> design != Design.TELL && ids.isNotEmpty() }) {
      val last = News.kept(context, saved.server)
      val fresh = last?.status == 200 && System.currentTimeMillis() - last.at in 0 until FRESH_MS
      if (changed || !fresh) News.ask(context, saved)
    }
    draw(context)
  }

  @Synchronized
  fun draw(context: Context) {
    val manager = AppWidgetManager.getInstance(context)
    val saved = Saved.read(context)
    val news = saved?.let { News.kept(context, it.server) }
    for ((design, ids) in placed(context)) {
      for (id in ids) {
        // An older Android refuses pictures larger than its screen; the other widgets go on.
        runCatching {
          manager.updateAppWidget(id, views(context, design, saved, news, id, manager.getAppWidgetOptions(id)))
        }
      }
    }
  }

  private fun placed(context: Context) =
    kinds.mapValues { AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, it.value)) }

  // One for each size that the widget may take, such as when the phone is turned.
  private fun views(
    context: Context, design: Design, saved: Saved?, news: News?, widget: Int, options: Bundle,
  ): RemoteViews {
    fun at(width: Float, height: Float) = view(context, design, saved, news, widget, width, height)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      @Suppress("DEPRECATION")
      val sizes = options.getParcelableArrayList<SizeF>(AppWidgetManager.OPTION_APPWIDGET_SIZES)
      if (!sizes.isNullOrEmpty()) return RemoteViews(sizes.associateWith { at(it.width, it.height) })
    }
    fun side(key: String, other: Float) = options.getInt(key).takeIf { it > 0 }?.toFloat() ?: other
    val wide = if (design == Design.COUNT || design == Design.TELL) 160f else 320f
    return RemoteViews(
      at(side(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, wide), side(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 160f)),
      at(side(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, wide), side(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 160f)),
    )
  }

  private fun view(
    context: Context, design: Design, saved: Saved?, news: News?, widget: Int, width: Float, height: Float,
  ): RemoteViews {
    val to = if (design == Design.TELL) Target.read(context, widget) else null
    val page = Page(context, design, saved, news, width, height, Target.of(to))
    fun id(name: String) = context.resources.getIdentifier("yana_widget_$name", "id", context.packageName)
    val views =
      RemoteViews(context.packageName, context.resources.getIdentifier("yana_widget", "layout", context.packageName))
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val (light, dark) = listOf(false, true).map { Icon.createWithBitmap(page.draw(it)) }
      views.setIcon(id("picture"), "setImageIcon", light, dark)
    } else {
      val night = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
      views.setImageViewBitmap(id("picture"), page.draw(night == Configuration.UI_MODE_NIGHT_YES))
    }
    // The picture has its own background and corners.
    views.setInt(id("root"), "setBackgroundResource", 0)
    views.setContentDescription(id("root"), page.spoken)
    // One for each widget, as each can have its own assistant.
    val tell = PendingIntent.getActivity(
      context, widget, TellActivity.intent(context, to), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    views.setOnClickPendingIntent(id("root"), if (design == Design.TELL) tell else open(context, page.newest))
    views.setInt(id("root"), "setLayoutDirection", if (page.rtl) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR)
    // Over the picture: where each chat of it is tapped.
    for ((group, parts) in mapOf("rows" to page.rows, "kites" to page.kites)) {
      views.setViewVisibility(id(group), if (parts.isEmpty()) View.GONE else View.VISIBLE)
      for (index in 0..2) {
        val part = id("${group}_$index")
        val chat = parts.getOrNull(index)
        val none = if (index < page.slots) View.INVISIBLE else View.GONE
        views.setViewVisibility(part, if (chat == null) none else View.VISIBLE)
        if (chat == null) continue
        views.setOnClickPendingIntent(part, open(context, chat))
        views.setContentDescription(part, if (group == "rows") page.spoken(chat) else page.title(chat))
      }
    }
    return views
  }

  // The chat, read by the app in src/widget.ts; without one, Yana.
  private fun open(context: Context, chat: Chat?): PendingIntent {
    val intent =
      context.packageManager.getLaunchIntentForPackage(context.packageName)!!.apply {
        if (chat == null) return@apply
        action = Intent.ACTION_VIEW
        removeCategory(Intent.CATEGORY_LAUNCHER)
        data = Uri.Builder().scheme("yana").authority("open").appendQueryParameter("path", chat.path).build()
      }
    return PendingIntent.getActivity(
      context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }
}
