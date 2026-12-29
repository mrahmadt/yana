package app.yana.widget

import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

// The app's side of the notes that wait (src/notes.ts).
class SpokenNotesModule : Module() {
  private val context get() = appContext.reactContext!!.applicationContext

  override fun definition() = ModuleDefinition {
    Name("SpokenNotes")

    AsyncFunction("count") Coroutine { -> withContext(Dispatchers.IO) { SpokenNotes.count(context) } }
    AsyncFunction("forget") Coroutine { -> withContext(Dispatchers.IO) { SpokenNotes.forget(context) } }
    // The phone is known to its server again, with a new secret.
    AsyncFunction("sendNow") Coroutine { ->
      withContext(Dispatchers.IO) { SpokenNotes.sendWaiting(context) }
      Unit
    }
  }
}
