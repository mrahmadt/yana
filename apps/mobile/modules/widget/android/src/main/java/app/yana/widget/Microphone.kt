package app.yana.widget

import android.annotation.SuppressLint
import android.content.Intent
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.ParcelFileDescriptor
import android.speech.RecognizerIntent
import androidx.annotation.RequiresApi
import kotlin.concurrent.thread

// What the person says, given to the phone's speech service, so that Yana decides when a note ends: with a microphone of
// its own the service stops after two seconds in which nobody spoke yet.
@RequiresApi(Build.VERSION_CODES.TIRAMISU)
@SuppressLint("MissingPermission") // TellActivity asks before.
class Microphone {
  private val pipe = ParcelFileDescriptor.createPipe()
  private val size = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
  private val recorder = AudioRecord(
    MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, size)
  @Volatile private var on = true

  // Throws when another app keeps the microphone.
  fun start() {
    recorder.startRecording()
    thread {
      // The end of the sound is the end of the note.
      runCatching {
        ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]).use { out ->
          val sound = ByteArray(size)
          while (on) {
            val read = recorder.read(sound, 0, size)
            if (read < 0) break
            out.write(sound, 0, read)
          }
        }
      }
      recorder.release()
    }
  }

  fun stop() {
    on = false
    runCatching { recorder.stop() }
  }

  // The service has its own copy by then. Closing the other end frees a write that nobody reads.
  fun close() {
    stop()
    for (end in pipe) runCatching { end.close() }
  }

  fun giveTo(request: Intent) {
    request.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pipe[0])
    request.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
    request.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
    request.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, RATE)
    // Goes on after a pause, until the sound ends.
    request.putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE)
  }

  private companion object {
    const val RATE = 16_000
  }
}
