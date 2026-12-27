package app.yana.widget

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

// A tapped widget that starts Yana again from Android's recent apps: Android first repeats how Yana was started before,
// and gives the tap while the app's JavaScript is not there yet. Kept as the activity's own, `getInitialURL` finds it
// (src/widget.ts).
class WidgetPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context) =
    listOf(
      object : ReactActivityLifecycleListener {
        private var activity: Activity? = null

        override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
          this.activity = activity
        }

        override fun onNewIntent(intent: Intent): Boolean {
          if (intent.data?.scheme == "yana" && intent.data?.host == "open") activity?.intent = intent
          return false
        }

        override fun onDestroy(activity: Activity) {
          this.activity = null
        }
      })
}
