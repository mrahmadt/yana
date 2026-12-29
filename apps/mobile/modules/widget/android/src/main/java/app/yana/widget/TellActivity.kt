package app.yana.widget

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import java.util.Locale

// "Tell Yana", as on the iPhone (plugins/capture): the phone listens, turns the note into words by itself and sends
// them, while Yana stays closed. Android gives a closed app no microphone, so a small sheet shows meanwhile, also over
// the lock screen. Opened by the widget and the tile; opened again while it listens, it ends and sends.
class TellActivity : Activity() {
  // By the names of their words, after `capture_`; SIGN_IN has the widgets' own.
  private enum class Phase(val word: String) {
    LISTENING("capture_listening"),
    SENDING("capture_sending"),
    SENT("capture_sent"),
    UNSENT("capture_unsent"),
    NOTHING("capture_nothing"),
    ALLOW("capture_allow"),
    FAILED("capture_failed"),
    SIGN_IN("signIn"),
  }

  private val main = Handler(Looper.getMainLooper())
  private var phase: Phase? = null
  private var asked = false
  private var saved: Saved? = null
  private var recognizer: SpeechRecognizer? = null
  // From Android 13. Before, the speech service has its own.
  private var microphone: Microphone? = null
  private var unquieten: (() -> Unit)? = null
  // Finished pieces, and the last one while it may still change.
  private var done = ""
  private var now = ""
  private var began = 0L
  private var heardAt = 0L
  private var ending = false
  private var note: SpokenNote? = null

  private lateinit var sheet: LinearLayout
  private lateinit var state: TextView
  private lateinit var words: TextView
  private lateinit var ring: View
  private lateinit var mic: View
  private lateinit var buttons: View

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    saved = Saved.read(this)
    // Later ones read it in the manifest.
    @Suppress("DEPRECATION")
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
    setFinishOnTouchOutside(false)
    draw()
  }

  override fun onResume() {
    super.onResume()
    if (phase != null) return
    when {
      saved == null -> close(Phase.SIGN_IN)
      checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED -> listen()
      asked -> close(Phase.ALLOW)
      else -> ask()
    }
  }

  // Pressed again.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    if (phase == Phase.LISTENING) end()
  }

  // The person went elsewhere: what was said until then counts. Back is Cancel.
  override fun onStop() {
    super.onStop()
    when (phase) {
      Phase.LISTENING -> if (isFinishing) cancel() else end()
      // A note that was not sent is still here when the person opens this again.
      Phase.SENDING, Phase.UNSENT, null -> {}
      else -> finish()
    }
  }

  override fun onDestroy() {
    main.removeCallbacksAndMessages(null)
    cancel()
    super.onDestroy()
  }

  // Android asks for the microphone only on an unlocked phone.
  private fun ask() {
    val guard = getSystemService(KeyguardManager::class.java)
    fun question() {
      asked = true
      requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 0)
    }
    if (!guard.isKeyguardLocked || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return question()
    guard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
      override fun onDismissSucceeded() = question()
      override fun onDismissCancelled() = finish()
      override fun onDismissError() = finish()
    })
  }

  // MARK: Listening

  private fun listen() {
    if (!SpeechRecognizer.isRecognitionAvailable(this)) return close(Phase.FAILED)
    val request = request()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val used = Microphone().also { microphone = it }
      if (runCatching { used.start() }.isFailure) {
        used.close()
        return close(Phase.FAILED)
      }
      used.giveTo(request)
    }
    quieten()
    show(Phase.LISTENING)
    // After the first drawing: before it, the phone gives no touch.
    sheet.post { touch() }
    began = SystemClock.elapsedRealtime()
    recognizer = SpeechRecognizer.createSpeechRecognizer(this).also {
      it.setRecognitionListener(listener)
      it.startListening(request)
    }
    main.postDelayed(clock, TICK)
  }

  private fun request() = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    putExtra(RecognizerIntent.EXTRA_LANGUAGE, language())
    putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY)
    } else {
      // Its own microphone, which `clock` stops. Some phones' services still end at the first silence.
      putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, LONGEST.toInt())
      putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, LONGEST.toInt())
    }
  }

  // Music and the like wait while the phone listens.
  private fun quieten() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val asked = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE).build()
    val audio = getSystemService(AudioManager::class.java)
    audio.requestAudioFocus(asked)
    unquieten = { audio.abandonAudioFocusRequest(asked) }
  }

  private fun deaf() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) microphone?.stop()
    unquieten?.invoke()
    unquieten = null
  }

  // Yana's language, as the person's phone has it (en-GB). Never another language: its words would make no sense.
  private fun language(): String {
    val language = saved?.language ?: "en"
    val own = resources.configuration.locales
    return (0 until own.size()).map { own[it] }.firstOrNull { it.language == language && it.country.isNotEmpty() }
      ?.let { Locale.Builder().setLanguage(it.language).setRegion(it.country).build().toLanguageTag() }
      ?: mapOf("ar" to "ar-SA", "es" to "es-ES")[language] ?: "en-US"
  }

  private val listener = object : RecognitionListener {
    override fun onReadyForSpeech(params: Bundle?) {}
    override fun onPartialResults(results: Bundle?) = hear(results, false)
    override fun onSegmentResults(results: Bundle) = hear(results, true)
    override fun onEndOfSegmentedSession() = heard(null)

    override fun onResults(results: Bundle?) {
      hear(results, true)
      heard(null)
    }

    override fun onError(error: Int) {
      Log.i(TAG, "Speech stopped: $error")
      heard(error)
    }

    // From -2 to 10.
    override fun onRmsChanged(level: Float) {
      val size = 1 + ((level + 2) / 12).coerceIn(0f, 1f) * 0.3f
      ring.animate().scaleX(size).scaleY(size).setDuration(TICK).start()
    }

    override fun onBeginningOfSpeech() {}
    override fun onBufferReceived(buffer: ByteArray?) {}
    override fun onEndOfSpeech() {}
    override fun onEvent(type: Int, params: Bundle?) {}
  }

  private fun hear(results: Bundle?, final: Boolean) {
    val sure = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
    // Google's service gives its newest words apart, until it is sure of them.
    val unsure = results?.getStringArrayList(UNSURE)?.firstOrNull().orEmpty()
    val text = "${sure.trim()} ${unsure.trim()}".trim()
    // Android can end a piece with nothing in it: what it last heard stands.
    if (text.isNotEmpty()) {
      if (text != now) heardAt = SystemClock.elapsedRealtime()
      now = text
    }
    if (final) {
      done = "$done $now".trim()
      now = ""
    }
  }

  private val clock = object : Runnable {
    override fun run() {
      if (phase != Phase.LISTENING) return
      val time = SystemClock.elapsedRealtime()
      val over = if (heardAt == 0L) time - began > SILENCE else time - heardAt > PAUSE
      if (over || time - began > LONGEST) end() else main.postDelayed(this, TICK)
    }
  }

  // Stops listening. The last words come a moment later.
  private fun end() {
    if (ending) return
    ending = true
    if (heardAt != 0L) show(Phase.SENDING)
    deaf()
    recognizer?.stopListening()
    main.postDelayed({ heard(null) }, LAST_WORDS)
  }

  // Android still tells that it stopped, which must not send what was heard.
  private fun cancel() {
    val used = recognizer
    recognizer = null
    deaf()
    used?.let(::drop)
    finish()
  }

  // `error`: why the phone stopped by itself.
  private fun heard(error: Int?) {
    // Back was pressed a moment ago.
    if (isFinishing) return cancel()
    val used = recognizer ?: return
    recognizer = null
    // Some services call it an error when Yana ends a note without words.
    val quiet = error == null || error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ||
      (ending && error == SpeechRecognizer.ERROR_CLIENT)
    ending = true
    deaf()
    // Not at once: it is still telling this.
    main.post { drop(used) }
    val text = "$done $now".trim()
    when {
      text.isNotEmpty() -> send(SpokenNote(text))
      quiet -> close(Phase.NOTHING)
      error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> close(Phase.ALLOW)
      else -> close(Phase.FAILED)
    }
  }

  // Android can throw here when the speech service has just gone.
  private fun drop(used: SpeechRecognizer) {
    runCatching { used.destroy() }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) microphone?.close()
  }

  private fun send(spoken: SpokenNote) {
    note = spoken
    show(Phase.SENDING)
    val app = applicationContext
    Thread {
      val name = spoken.send(app)
      runOnUiThread {
        when {
          name != null -> close(Phase.SENT, name)
          isDestroyed -> {}
          else -> show(Phase.UNSENT)
        }
      }
    }.start()
  }

  // MARK: The sheet

  // Shows how it ended for a moment.
  private fun close(last: Phase, name: String? = null) {
    if (isDestroyed) return
    show(last, name)
    if (last == Phase.SENT) touch()
    main.postDelayed({ finish() }, if (last == Phase.SENT || last == Phase.NOTHING) 3_000 else 4_000)
  }

  private fun show(next: Phase, name: String? = null) {
    if (isDestroyed) return
    phase = next
    val awake = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
    if (next == Phase.LISTENING || next == Phase.SENDING) window.addFlags(awake) else window.clearFlags(awake)
    // With Yana's own lock on, or on a locked phone, no names.
    val hidden = saved?.lock == true || getSystemService(KeyguardManager::class.java).isKeyguardLocked
    state.text = text(next.word).replace("{{name}}", if (hidden) "Yana" else name.orEmpty())
    words.text = note?.text
    words.visibility = if (next == Phase.UNSENT) View.VISIBLE else View.GONE
    buttons.visibility = if (next == Phase.LISTENING || next == Phase.UNSENT) View.VISIBLE else View.GONE
    mic.visibility = if (next == Phase.LISTENING) View.VISIBLE else View.GONE
    sheet.visibility = View.VISIBLE
  }

  private fun touch() {
    val kind = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.LONG_PRESS
    sheet.performHapticFeedback(kind)
  }

  private val dark get() =
    resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
  private val language by lazy { Look.language(this, saved) }
  private fun text(key: String): String = Look.words(this).getValue(language).getString(key)
  private fun color(name: String) = Look.color(this, dark, name)
  private fun size(name: String) = Look.size(this, name)
  private fun px(dp: Float) = Math.round(dp * resources.displayMetrics.density)
  private fun px(name: String) = px(size(name))

  private fun draw() {
    val rtl = language == "ar"
    state = line("title", SEMIBOLD).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
    words = line("body", REGULAR).apply { maxLines = 6 }
    val kite = ImageView(this).apply {
      setImageBitmap(Look.kite(this@TellActivity, dark))
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    val round = px("height")
    ring = View(this).apply { background = shape(color("tonal"), round.toFloat()) }
    mic = FrameLayout(this).apply {
      clipChildren = false
      addView(ring, FrameLayout.LayoutParams(round, round, Gravity.CENTER))
      addView(ImageView(context).apply {
        background = shape(color("action"), round.toFloat())
        setImageResource(R.drawable.yana_mic)
        imageTintList = ColorStateList.valueOf(color("onAction"))
        scaleType = ImageView.ScaleType.CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      }, FrameLayout.LayoutParams(round, round, Gravity.CENTER))
    }
    val head = LinearLayout(this).apply {
      gravity = Gravity.CENTER_VERTICAL
      clipChildren = false
      minimumHeight = round
      addView(kite, LinearLayout.LayoutParams(px("gapWide") * 2, px("gapWide") * 2))
      addView(state, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply {
        marginStart = px("gap")
        marginEnd = px("gap")
      })
      addView(mic, LinearLayout.LayoutParams(round, round))
    }
    buttons = LinearLayout(this).apply {
      addView(button("capture_cancel", "panel", "ink", "border", "pressed") {
        cancel()
      }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginEnd = px("gap") })
      addView(button("capture_send", "action", "onAction", "action", "actionPressed") {
        val unsent = note
        if (unsent == null) end() else send(unsent)
      }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
    }
    sheet = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      clipChildren = false
      clipToPadding = false
      background = shape(color("panel"), px("corner").toFloat())
      setPadding(px("gapWide"), px("gapWide"), px("gapWide"), px("gapWide"))
      visibility = View.INVISIBLE
      addView(head, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
      addView(words, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = px("gap") })
      addView(buttons, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = px("gapWide") })
    }
    val wide = minOf(resources.displayMetrics.widthPixels - 2 * px("gap"), px("width"))
    setContentView(FrameLayout(this).apply {
      layoutDirection = if (rtl) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
      fitsSystemWindows = true
      addView(sheet, FrameLayout.LayoutParams(wide, WRAP_CONTENT, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply {
        bottomMargin = px("gap")
      })
    })
  }

  private fun shape(fill: Int, corner: Float, line: Int = fill) = GradientDrawable().apply {
    setColor(fill)
    cornerRadius = corner
    setStroke(px(1f), line)
  }

  private fun line(style: String, weight: Int) = TextView(this).apply { write(this, style, weight, "ink") }

  private fun write(view: TextView, style: String, weight: Int, ink: String) {
    val (face, variation) = Look.face(this, weight, language == "ar")
    view.typeface = face
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) view.fontVariationSettings = variation
    view.setTextSize(TypedValue.COMPLEX_UNIT_SP, size(style))
    view.setTextColor(color(ink))
    view.textLocale = Locale.forLanguageTag(language)
    view.textAlignment = View.TEXT_ALIGNMENT_VIEW_START
  }

  private fun button(word: String, fill: String, ink: String, edge: String, pressed: String, press: () -> Unit) =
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

  companion object {
    private const val TAG = "TellYana"
    private const val UNSURE = "android.speech.extra.UNSTABLE_TEXT"
    // As in CaptureSession.swift: no new words for this long ends a note; so does saying nothing at all, or going on and on.
    private const val PAUSE = 2_000L
    private const val SILENCE = 8_000L
    private const val LONGEST = 60_000L
    private const val LAST_WORDS = 3_000L
    private const val TICK = 200L

    fun intent(context: Context): Intent =
      Intent(context, TellActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
  }
}
