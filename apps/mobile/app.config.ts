import type { ExpoConfig } from 'expo/config';

// The one ID of the app in both stores; it is also the topic of the push relay in Yana Cloud.
const APP_ID = 'app.yana';

const config: ExpoConfig = {
  name: 'Yana',
  slug: 'yana',
  scheme: 'yana',
  version: '0.0.0',
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  icon: '../../brand/app-icons/ios/AppIcon-1024.png',
  ios: {
    bundleIdentifier: APP_ID,
    supportsTablet: false,
    infoPlist: {
      // A Yana server on the home network is often on plain http, as in a browser.
      NSAppTransportSecurity: { NSAllowsArbitraryLoadsInWebContent: true, NSAllowsLocalNetworking: true },
      NSLocalNetworkUsageDescription: 'Yana connects to your Yana server on your network.',
      NSMicrophoneUsageDescription: 'Yana uses the microphone when you dictate a message.',
      NSCameraUsageDescription: 'Yana uses the camera when you take a photo to send to an assistant.',
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: APP_ID,
    softwareKeyboardLayoutMode: 'resize',
    adaptiveIcon: {
      foregroundImage: '../../brand/app-icons/android/ic_launcher_foreground.png',
      backgroundImage: '../../brand/app-icons/android/ic_launcher_background.png',
      monochromeImage: '../../brand/app-icons/android/ic_launcher_monochrome.png',
    },
    permissions: [
      'android.permission.RECORD_AUDIO',
      'android.permission.MODIFY_AUDIO_SETTINGS',
      'android.permission.CAMERA',
    ],
  },
  plugins: [['expo-build-properties', { android: { usesCleartextTraffic: true } }]],
};

export default config;
