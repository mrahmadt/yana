import { AndroidConfig, type ConfigPlugin, withAndroidManifest } from 'expo/config-plugins';

// Android starts the app again when the density of the screen changes, which loses the text being typed. The two screens
// of a phone that folds often differ in it. React Native lays its screens out again by itself.
export const withFold: ConfigPlugin = (config) =>
  withAndroidManifest(config, (changed) => {
    const { $ } = AndroidConfig.Manifest.getMainActivityOrThrow(changed.modResults);
    const handled = $['android:configChanges']?.split('|') ?? [];
    if (!handled.includes('density')) $['android:configChanges'] = [...handled, 'density'].join('|');
    return changed;
  });
