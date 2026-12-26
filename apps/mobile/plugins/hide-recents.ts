import { type ConfigPlugin, withMainActivity } from 'expo/config-plugins';

// Android, with Yana's own lock on (src/lock-screen.tsx): the list of open apps does not show what is in Yana. The app
// itself hears too late that it leaves the front. Android has this from version 13. `yana.json`: src/settings.ts.
const CODE = `
  override fun onPause() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val saved = java.io.File(filesDir, "yana.json")
      val lock = saved.exists() && org.json.JSONObject(saved.readText()).optBoolean("lock")
      setRecentsScreenshotEnabled(!lock)
    }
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
