package app.yana.widget

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.drawable.RippleDrawable
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.ScrollView
import org.json.JSONObject

// Whom a "Tell Yana" widget gives its notes. Android opens it when the person places one, and when they change it.
class TellChoiceActivity : SheetActivity() {
  private var widget = AppWidgetManager.INVALID_APPWIDGET_ID
  private lateinit var list: LinearLayout

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    widget = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget)
    if (widget == AppWidgetManager.INVALID_APPWIDGET_ID) return finish()
    // Also without a choice the widget is placed.
    setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget))
    list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    val head = line("title", SEMIBOLD).apply { text = text("capture_to") }
    val scroll = ScrollView(this).apply { addView(list) }
    put(sheet().apply {
      addView(head, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { bottomMargin = px("gap") })
      // As high as its rows, and no higher than the screen.
      addView(scroll, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT, 1f))
    })
    row(null, text("capture_account"), null)
    val phone = saved ?: return note("signIn")
    Thread {
      val (status, bytes) = News.get(phone, "targets")
      val spaces = bytes?.let { runCatching { JSONObject(String(it)).getJSONArray("spaces") }.getOrNull() }
      runOnUiThread {
        if (isDestroyed) return@runOnUiThread
        if (spaces == null) return@runOnUiThread note(when (status) { 401 -> "signIn"; 404 -> "oldServer"; else -> "unreachable" })
        for (at in 0 until spaces.length()) {
          val space = spaces.getJSONObject(at)
          val name = space.getString("name")
          row("space/${space.getString("id")}/$name", name, text("capture_space"))
          val assistants = space.getJSONArray("assistants")
          for (each in 0 until assistants.length()) {
            val one = assistants.getJSONObject(each)
            row("assistant/${one.getString("id")}/${one.getString("name")}", one.getString("name"), name)
          }
        }
      }
    }.start()
  }

  private fun note(word: String) =
    list.addView(line("label", REGULAR).apply {
      text = text(word)
      setPadding(0, px("gap"), 0, px("gap"))
    })

  private fun row(to: String?, name: String, under: String?) {
    val now = Target.of(Target.read(this, widget))
    val mark = RadioButton(this).apply {
      isChecked = now?.id == Target.of(to)?.id
      buttonTintList = ColorStateList.valueOf(color("action"))
      isClickable = false
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      background = null
    }
    val words = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      addView(line("body", REGULAR).apply { text = name })
      if (under != null) addView(line("label", REGULAR).apply {
        text = under
        setTextColor(color("muted"))
      })
    }
    list.addView(LinearLayout(this).apply {
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = px("height")
      isSelected = mark.isChecked
      background = RippleDrawable(ColorStateList.valueOf(color("pressed")), null, shape(color("panel"), px("button").toFloat()))
      addView(mark)
      addView(words, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = px("gap") })
      setOnClickListener { choose(to) }
    }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
  }

  private fun choose(to: String?) {
    Target.write(this, widget, to)
    val app = applicationContext
    Thread { Widgets.draw(app) }.start()
    finish()
  }
}
