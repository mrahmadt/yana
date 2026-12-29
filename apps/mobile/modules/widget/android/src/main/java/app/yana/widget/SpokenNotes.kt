package app.yana.widget

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.util.Log
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock
import org.json.JSONObject

// The notes that the person spoke to the phone, each a file until the server has it, as on the iPhone
// (modules/spoken-notes). One that finds no connection waits: Android starts `SpokenNotesJob` when there is one, also with
// Yana closed and after the phone was off.
object SpokenNotes {
  sealed interface Outcome {
    // To the assistant of this name.
    data class Sent(val name: String) : Outcome
    data object Waiting : Outcome
    data object Refused : Outcome
  }

  private const val TAG = "TellYana"
  private const val JOB = 5352
  private const val WAIT_MS = 10_000
  // The first time after a try without an answer; each next one waits this much longer.
  private const val AGAIN_MS = 60_000L
  // After this long, as when the server is gone for good, the person is told.
  private const val LONGEST_MS = 7 * 24 * 3600 * 1000L
  // As in src/push.ts.
  private const val CHANNEL = "news"

  private val sending = ReentrantLock()
  // Being sent now by the sheet.
  private val busy = mutableSetOf<String>()

  fun send(context: Context, note: SpokenNote): Outcome {
    synchronized(busy) { busy.add(note.id) }
    try {
      keep(context, note)
      return post(context, note).also { if (it == Outcome.Waiting) later(context) }
    } finally {
      synchronized(busy) { busy.remove(note.id) }
    }
  }

  // All that wait, the oldest first. False: some still do.
  fun sendWaiting(context: Context): Boolean = sending.withLock {
    for (note in waiting(context)) {
      // Being sent by the sheet, or sent by it since the list was read.
      if (synchronized(busy) { note.id in busy } || !file(context, note).exists()) continue
      when (post(context, note)) {
        Outcome.Waiting -> {
          later(context)
          return false
        }
        Outcome.Refused -> tellUnsent(context, note.text)
        is Outcome.Sent -> {}
      }
    }
    true
  }

  fun count(context: Context) = waiting(context).size

  // The person leaves this account.
  fun forget(context: Context) {
    folder(context).deleteRecursively()
    context.getSystemService(JobScheduler::class.java).cancel(JOB)
  }

  private fun post(context: Context, note: SpokenNote): Outcome {
    val saved = Saved.read(context) ?: return Outcome.Waiting
    val (status, answer) = runCatching { ask(saved, note) }.getOrDefault(0 to "")
    Log.i(TAG, "Answer $status, spoken ${(System.currentTimeMillis() - note.at) / 1000} s ago")
    val json = runCatching { JSONObject(answer) }.getOrNull()
    val name = json?.optString("name").orEmpty()
    if (status == 200 && name.isNotEmpty()) {
      file(context, note).delete()
      return Outcome.Sent(name)
    }
    // The server's own no is JSON; that of a proxy whose server is off is not. After a 401 the note waits until the person
    // opens Yana, which gets a new secret each time.
    val refused = json != null && status in 400..499 && status !in setOf(401, 408, 409, 429)
    if (!refused && System.currentTimeMillis() - note.at < LONGEST_MS) return Outcome.Waiting
    // Not when the person left meanwhile, which deleted it.
    return if (file(context, note).delete()) Outcome.Refused else Outcome.Waiting
  }

  private fun ask(saved: Saved, note: SpokenNote): Pair<Int, String> {
    val connection = URL("${saved.server}/api/phone/capture").openConnection() as HttpURLConnection
    try {
      connection.connectTimeout = WAIT_MS
      connection.readTimeout = WAIT_MS
      connection.requestMethod = "POST"
      connection.doOutput = true
      connection.setRequestProperty("Authorization", "Bearer ${saved.secret}")
      connection.setRequestProperty("Content-Type", "application/json")
      connection.outputStream.use { it.write(note.body().toByteArray()) }
      val status = connection.responseCode
      val stream = if (status < 400) connection.inputStream else connection.errorStream
      return status to stream?.use { String(it.readBytes()) }.orEmpty()
    } finally {
      connection.disconnect()
    }
  }

  // By Android, when there is a connection.
  private fun later(context: Context) {
    val jobs = context.getSystemService(JobScheduler::class.java)
    // Given again, it would forget how often it tried.
    if (jobs.getPendingJob(JOB) != null) return
    jobs.schedule(
      JobInfo.Builder(JOB, ComponentName(context, SpokenNotesJob::class.java))
        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
        .setBackoffCriteria(AGAIN_MS, JobInfo.BACKOFF_POLICY_LINEAR)
        .setPersisted(true)
        .build())
  }

  // With what the person said, so that it is not lost.
  fun tellUnsent(context: Context, text: String) {
    val title = Look.words(context).getValue(Look.language(context, Saved.read(context))).getString("capture_unsent")
    val open = context.packageManager.getLaunchIntentForPackage(context.packageName)!!
    @Suppress("DEPRECATION")
    val notification =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(context, CHANNEL) else Notification.Builder(context)
    context.getSystemService(NotificationManager::class.java).notify(
      "capture-${System.currentTimeMillis()}", 0,
      notification
        .setSmallIcon(context.resources.getIdentifier("notification_icon", "drawable", context.packageName))
        .setContentTitle(title)
        .setContentText(text)
        .setStyle(Notification.BigTextStyle().bigText(text))
        .setAutoCancel(true)
        .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
        .build())
  }

  private fun folder(context: Context) = File(context.noBackupFilesDir, "yana-notes")

  private fun file(context: Context, note: SpokenNote) = File(folder(context), "${note.id}.json")

  private fun keep(context: Context, note: SpokenNote) {
    folder(context).mkdirs()
    // Whole or not at all.
    val part = File(folder(context), "${note.id}.part")
    part.writeText(note.kept())
    part.renameTo(file(context, note))
  }

  // Those of the account that is signed in here. One of another account is deleted.
  private fun waiting(context: Context): List<SpokenNote> {
    val saved = Saved.read(context) ?: return emptyList()
    val kept = folder(context).listFiles { file -> file.extension == "json" }.orEmpty()
      .mapNotNull { runCatching { SpokenNote.read(it.readText()) }.getOrNull() }
    val (own, others) = kept.partition { it.server == saved.server && (it.person == null || it.person == saved.person) }
    for (note in others) file(context, note).delete()
    return own.sortedBy { it.at }
  }
}

class SpokenNotesJob : JobService() {
  override fun onStartJob(job: JobParameters): Boolean {
    Thread {
      val all = runCatching { SpokenNotes.sendWaiting(applicationContext) }.getOrDefault(false)
      jobFinished(job, !all)
    }.start()
    return true
  }

  // The connection is gone again.
  override fun onStopJob(job: JobParameters) = true
}
