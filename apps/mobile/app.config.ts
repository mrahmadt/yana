import type { ExpoConfig } from 'expo/config';
import { clarity } from '../../packages/design/generated/clarity.native.ts';
import en from '../web/src/locales/en.json';
import { withNotificationService } from './plugins/notification-service.ts';
import { pushWords } from './src/news-words.ts';

// The one ID of the app in both stores; it is also the topic of the push relay in Yana Cloud.
const APP_ID = 'app.yana';
const reasons = en.mobile.permissions;
const FONT = '../../packages/design/fonts/RethinkSans-VF.ttf';
const LOGO = '../../brand/logo/png';
// `store`: a build for TestFlight and the App Store, whose pushes come through Apple's production service.
const apns = process.env.YANA_BUILD === 'store' ? 'production' : 'development';
// Firebase's file for the Android app, which its pushes need. It is not in the repository.
const googleServicesFile = process.env.GOOGLE_SERVICES_FILE;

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
    appleTeamId: process.env.APPLE_TEAM_ID,
    supportsTablet: false,
    infoPlist: {
      // A Yana server is the person's own, at an address they type, and at home it is often on plain http.
      // NSAllowsLocalNetworking stays out: with it, iOS ignores NSAllowsArbitraryLoads.
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: true },
      NSLocalNetworkUsageDescription: reasons.localNetwork,
      NSPhotoLibraryAddUsageDescription: reasons.photos,
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: APP_ID,
    ...(googleServicesFile && { googleServicesFile }),
    softwareKeyboardLayoutMode: 'resize',
    adaptiveIcon: {
      foregroundImage: '../../brand/app-icons/android/ic_launcher_foreground.png',
      backgroundImage: '../../brand/app-icons/android/ic_launcher_background.png',
      monochromeImage: '../../brand/app-icons/android/ic_launcher_monochrome.png',
    },
    // Declared by a library for following a location all the time, which Yana does not do; Google Play asks about it.
    blockedPermissions: ['android.permission.FOREGROUND_SERVICE_LOCATION'],
    permissions: ['android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS'],
  },
  extra: { apns },
  plugins: [
    ['expo-build-properties', { android: { usesCleartextTraffic: true } }],
    ['expo-camera', { cameraPermission: reasons.camera, microphonePermission: reasons.microphone }],
    [
      'expo-font',
      {
        ios: { fonts: [FONT] },
        // Android takes a weight from a variable font only when it is told where each one is.
        android: {
          fonts: [
            {
              fontFamily: 'Rethink Sans',
              path: FONT,
              fontDefinitions: [400, 500, 600].map((weight) => ({ weight, axes: { wght: weight } })),
            },
          ],
        },
      },
    ],
    [
      'expo-notifications',
      {
        icon: '../../brand/app-icons/android/ic_notification.png',
        color: clarity.colors.light.action,
        defaultChannel: 'news',
        mode: apns,
      },
    ],
    [
      'expo-location',
      {
        locationWhenInUsePermission: reasons.location,
        locationAlwaysAndWhenInUsePermission: reasons.locationAlways,
        isAndroidBackgroundLocationEnabled: true,
      },
    ],
    [
      'expo-speech-recognition',
      { microphonePermission: reasons.microphone, speechRecognitionPermission: reasons.speech },
    ],
    [
      'expo-audio',
      // Only for recording what a person dictates: nothing plays or records while the app is closed.
      { microphonePermission: reasons.microphone, enableBackgroundPlayback: false, enableBackgroundRecording: false },
    ],
    ['expo-local-authentication', { faceIDPermission: reasons.faceId }],
    'expo-secure-store',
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

export default withNotificationService(config, { words: pushWords(en.desktop.news, en.mobile.news) });
