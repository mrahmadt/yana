package app.yana.widget

import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

// The app's side of the widgets (src/widget.ts).
class WidgetModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("Widget")

    // What they need to ask the server by themselves, as `Saved` reads it; null once this phone is signed out. Ends when
    // they show the answer, as Android may stop the app after that. They ask on a thread of their own: Expo's other modules
    // wait for the usual one, such as a notification that arrives.
    AsyncFunction("tell") Coroutine { saved: String? ->
      appContext.reactContext?.let { context ->
        Saved.write(context, saved)
        withContext(Dispatchers.IO) { Widgets.refresh(context, true) }
      }
    }
  }
}
