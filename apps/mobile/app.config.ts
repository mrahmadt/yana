import type { ExpoConfig } from 'expo/config';
import { clarity } from '../../packages/design/generated/clarity.native.ts';
import en from '../web/src/locales/en.json';

// The one ID of the app in both stores; it is also the topic of the push relay in Yana Cloud.
const APP_ID = 'app.yana';
const reasons = en.mobile.permissions;
const FONTS = '../../packages/design/fonts';
const LOGO = '../../brand/logo/png';

const config: ExpoConfig = {
  name: 'Yana',
  slug: 'yana',
  scheme: 'yana',
  version: '0.1.0',
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  icon: '../../brand/app-icons/ios/AppIcon-1024.png',
  ios: {
    bundleIdentifier: APP_ID,
    supportsTablet: false,
    infoPlist: {
      // A Yana server is the person's own, at an address they type, and at home it is often on plain http.
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: true, NSAllowsLocalNetworking: true },
      NSLocalNetworkUsageDescription: reasons.localNetwork,
      NSPhotoLibraryAddUsageDescription: reasons.photos,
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
    permissions: ['android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS'],
  },
  plugins: [
    ['expo-build-properties', { android: { usesCleartextTraffic: true } }],
    ['expo-camera', { cameraPermission: reasons.camera, microphonePermission: reasons.microphone }],
    ['expo-font', { fonts: [`${FONTS}/RethinkSans-VF.ttf`] }],
    [
      'expo-splash-screen',
      {
        image: `${LOGO}/yana-kite-color-light.png`,
        imageWidth: 120,
        backgroundColor: clarity.colors.light.canvas,
        dark: { image: `${LOGO}/yana-kite-color-dark.png`, backgroundColor: clarity.colors.dark.canvas },
      },
    ],
  ],
};

export default config;
