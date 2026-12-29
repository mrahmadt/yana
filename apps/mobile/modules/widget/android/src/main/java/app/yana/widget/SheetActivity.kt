package app.yana.widget

import android.app.Activity
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.util.Locale

// A small sheet over what the person was looking at, in Yana's look and language.
abstract class SheetActivity : Activity() {
  protected val saved by lazy { Saved.read(this) }

  protected val dark get() =
    resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
  protected val language by lazy { Look.language(this, saved) }
  protected fun text(key: String): String = Look.words(this).getValue(language).getString(key)
  protected fun color(name: String) = Look.color(this, dark, name)
  protected fun size(name: String) = Look.size(this, name)
  protected fun px(dp: Float) = Math.round(dp * resources.displayMetrics.density)
  protected fun px(name: String) = px(size(name))

  protected fun shape(fill: Int, corner: Float, line: Int = fill) = GradientDrawable().apply {
    setColor(fill)
    cornerRadius = corner
    setStroke(px(1f), line)
  }

  protected fun line(style: String, weight: Int) = TextView(this).apply { write(this, style, weight, "ink") }

  protected fun write(view: TextView, style: String, weight: Int, ink: String) {
    val (face, variation) = Look.face(this, weight, language == "ar")
    view.typeface = face
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) view.fontVariationSettings = variation
    view.setTextSize(TypedValue.COMPLEX_UNIT_SP, size(style))
    view.setTextColor(color(ink))
    view.textLocale = Locale.forLanguageTag(language)
    view.textAlignment = View.TEXT_ALIGNMENT_VIEW_START
  }

  protected fun button(word: String, fill: String, ink: String, edge: String, pressed: String, press: () -> Unit) =
    Button(this).apply {
      write(this, "label", MEDIUM, ink)
      text = text(word)
      isAllCaps = false
      gravity = Gravity.CENTER
      textAlignment = View.TEXT_ALIGNMENT_GRAVITY
      stateListAnimator = null
      minHeight = px("height")
      background = RippleDrawable(
        ColorStateList.valueOf(color(pressed)), shape(color(fill), px("button").toFloat(), color(edge)), null)
      setOnClickListener { press() }
    }

  protected fun sheet() = LinearLayout(this).apply {
    orientation = LinearLayout.VERTICAL
    clipChildren = false
    clipToPadding = false
    background = shape(color("panel"), px("corner").toFloat())
    setPadding(px("gapWide"), px("gapWide"), px("gapWide"), px("gapWide"))
  }

  // At the bottom of the screen.
  protected fun put(sheet: View) {
    val wide = minOf(resources.displayMetrics.widthPixels - 2 * px("gap"), px("width"))
    setContentView(FrameLayout(this).apply {
      layoutDirection = if (language == "ar") View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
      fitsSystemWindows = true
      addView(sheet, FrameLayout.LayoutParams(wide, WRAP_CONTENT, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply {
        bottomMargin = px("gap")
        topMargin = px("gap")
      })
    })
  }
}
