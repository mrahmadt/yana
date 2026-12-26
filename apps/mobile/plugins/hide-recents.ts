import { type ConfigPlugin, withMainActivity } from 'expo/config-plugins';

// Android, with Yana's own lock on (src/lock-screen.tsx): the list of open apps does not show what is in Yana. The app
// itself hears too late that it leaves the front. Android has this from version 13. `yana.json`: src/settings.ts.
// Read when Yana comes to the front, as Android takes the picture before it says that Yana leaves; and when it leaves,
// for a lock just turned on or off, which counts from the next time.
const CODE = `
  private fun hideRecents() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    val saved = java.io.File(filesDir, "yana.json")
    val lock = runCatching { org.json.JSONObject(saved.readText()).optBoolean("lock") }.getOrDefault(false)
    setRecentsScreenshotEnabled(!lock)
  }

  override fun onResume() {
    super.onResume()
    hideRecents()
  }

  override fun onPause() {
    hideRecents()
    super.onPause()
  }
`;
const START = 'class MainActivity : ReactActivity() {\n';

export const withHiddenRecents: ConfigPlugin = (config) =>
  withMainActivity(config, (changed) => {
    const { contents } = changed.modResults;
    if (!contents.includes(START)) throw new Error('MainActivity.kt does not begin as expected');
    if (!contents.includes(CODE)) changed.modResults.contents = contents.replace(START, START + CODE);
    return changed;
  });
