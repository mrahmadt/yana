package app.yana.widget

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// The app's side of the widgets (src/widget.ts).
class WidgetModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("Widget")

    // What they need to ask the server by themselves, as `Saved` reads it; null once this phone is signed out. Ends when
    // they show the answer, as Android may stop the app after that.
    AsyncFunction("tell") { saved: String? ->
      appContext.reactContext?.let { context ->
        Saved.write(context, saved)
        Widgets.refresh(context, true)
      }
    }
  }
}
