package app.yana.homedirect

import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.webkit.WebView
import com.reactnativecommunity.webview.RNCWebViewClient
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.math.BigInteger
import java.security.MessageDigest
import java.util.function.BiPredicate

// The direct way at home (apps/web/src/direct.ts): keeps the one address and key whose certificate the web view
// accepts, in memory only. The web view asks here (patches/react-native-webview), on the main thread as all of this.
class HomeDirectModule : Module() {
  private data class Pin(val address: Pair<String?, Int>, val key: String)

  private var pin: Pin? = null

  override fun definition() = ModuleDefinition {
    Name("HomeDirect")

    OnCreate {
      RNCWebViewClient.acceptsCertificate = BiPredicate(::accepts)
    }

    AsyncFunction("setPin") { host: String, port: Int, key: String ->
      set(Pin(host to port, key))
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
  }

  // Whether this is the person's own server at home. Never for a page that the view itself opens. Before Android 10 the
  // certificate cannot be read: such a phone stays on the page's address.
  private fun accepts(view: WebView, error: SslError): Boolean {
    val pin = pin ?: return false
    val page = view.url ?: return false
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false
    if (addressOf(error.url) != pin.address || addressOf(page) == pin.address) return false
    val key = error.certificate.x509Certificate?.publicKey?.encoded ?: return false
    val hash = BigInteger(1, MessageDigest.getInstance("SHA-256").digest(key))
    return hash.toString(16).padStart(64, '0') == pin.key
  }

  private fun addressOf(url: String): Pair<String?, Int> =
    Uri.parse(url).let { it.host to if (it.port == -1) 443 else it.port }
}
