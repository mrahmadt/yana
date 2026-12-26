package app.yana.homedirect

import android.webkit.WebView
import com.reactnativecommunity.webview.RNCWebViewClient
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// The direct way at home (apps/web/src/direct.ts): tells the web view the one address and key whose certificate it
// accepts, in memory only. The web view itself checks them (patches/react-native-webview), on the main thread as all of
// this.
class HomeDirectModule : Module() {
  private data class Pin(val host: String, val port: Int, val key: String)

  // As long as the web view keeps it, also when the app's JavaScript starts again.
  private companion object {
    var pin: Pin? = null
  }

  override fun definition() = ModuleDefinition {
    Name("HomeDirect")

    AsyncFunction("setPin") { host: String, port: Int, key: String ->
      set(Pin(host, port, key))
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("clearPin") {
      set(null)
    }.runOnQueue(Queues.MAIN)
  }

  private fun set(next: Pin?) {
    if (next == pin) return
    // Android asks once for each address and certificate, and remembers the answer for all web views of the app. A
    // connection that is open stays open.
    if (pin != null) {
      appContext.reactContext?.let { context ->
        WebView(context).run {
          clearSslPreferences()
          destroy()
        }
      }
    }
    pin = next
    val key = next?.key?.chunked(2)?.map { it.toInt(16).toByte() }?.toByteArray()
    RNCWebViewClient.setHome(next?.host, next?.port ?: 0, key)
  }
}
