import type { ExpoConfig } from 'expo/config';
import { LANGUAGES } from '../../packages/contracts/src/languages.ts';
import { clarity } from '../../packages/design/generated/clarity.native.ts';
import ar from '../web/src/locales/ar.json';
import en from '../web/src/locales/en.json';
import es from '../web/src/locales/es.json';
import { withCapture } from './plugins/capture.ts';
import { withFold } from './plugins/fold.ts';
import { withHiddenRecents } from './plugins/hide-recents.ts';
import { withLicenses } from './plugins/licenses.ts';
import { withNotificationService } from './plugins/notification-service.ts';
import { withWatch } from './plugins/watch.ts';
import { withWidget } from './plugins/widget.ts';
import { captureWords, pushWords, widgetWords } from './src/news-words.ts';

// The one ID of the app in both stores; it is also the topic of the push relay in Yana Cloud.
const APP_ID = 'app.yana';
const reasons = en.mobile.permissions;
// MESSAGE_FILES_MAX of packages/contracts/src/files.ts: what one message takes.
const MESSAGE_FILES = 10;
const FONTS = '../../packages/design/fonts';
const FONT = `${FONTS}/RethinkSans-VF.ttf`;
// The weights of the text styles (`text` in packages/design/src/tokens.ts).
const ARABIC = { 400: 'Regular', 500: 'Medium', 600: 'SemiBold' };
const arabicFonts = Object.entries(ARABIC).map(([weight, name]) => ({
  weight: Number(weight),
  path: `${FONTS}/IBMPlexSansArabic-${name}.ttf`,
}));
const LOGO = '../../brand/logo/png';
// `store`: a build for TestFlight and the App Store, whose pushes come through Apple's production service.
const apns = process.env.YANA_BUILD === 'store' ? 'production' : 'development';
// Firebase's file for the Android app, which its pushes need. It is not in the repository.
const googleServicesFile = process.env.GOOGLE_SERVICES_FILE;

// What the system shows by itself, in the phone's language: the reasons beside its permission questions, and on iOS the
// words of a push that the notification extension did not get to.
const texts = { en, ar, es };
const pushTexts = Object.fromEntries(
  LANGUAGES.map((language) => [language, pushWords(texts[language].desktop.news, texts[language].mobile.news)]),
);
const widgetTexts = Object.fromEntries(
  LANGUAGES.map((language) => {
    const { desktop, mobile } = texts[language];
    return [language, { ...widgetWords(desktop.news, mobile.news, mobile.widget), ...captureWords(mobile.capture) }];
  }),
);
const phrases = Object.fromEntries(LANGUAGES.map((language) => [language, texts[language].mobile.capture.tell]));
const locales = Object.fromEntries(
  LANGUAGES.map((language) => {
    const { localNetwork, photos, photoLibrary, camera, microphone, speech, location, locationAlways, faceId } =
      texts[language].mobile.permissions;
    const ios = {
      NSLocalNetworkUsageDescription: localNetwork,
      NSPhotoLibraryAddUsageDescription: photos,
      NSPhotoLibraryUsageDescription: photoLibrary,
      NSCameraUsageDescription: camera,
      NSMicrophoneUsageDescription: microphone,
      NSSpeechRecognitionUsageDescription: speech,
      NSLocationWhenInUseUsageDescription: location,
      NSLocationAlwaysAndWhenInUseUsageDescription: locationAlways,
      NSFaceIDUsageDescription: faceId,
      'Localizable.strings': { ...pushTexts[language], ...captureWords(texts[language].mobile.capture) },
    };
    return [language, { ios }];
  }),
);

const config: ExpoConfig = {
  name: 'Yana',
  slug: 'yana',
  scheme: 'yana',
  version: '0.1.0',
  // Upright; the computer's window in full screen turns, and so does an iPhone Duo (src/turn.ts).
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  locales,
  icon: '../../brand/app-icons/ios/AppIcon-1024.png',
  ios: {
    bundleIdentifier: APP_ID,
    appleTeamId: process.env.APPLE_TEAM_ID,
    supportsTablet: true,
    // Saved passwords are suggested at the sign-in of a server with a Yana Cloud address. iOS reads
    // /.well-known/apple-app-site-association of yana-assistants.com, in the yana-web repository.
    associatedDomains: ['webcredentials:*.yana-assistants.com'],
    infoPlist: {
      // An iPhone starts upright and may be turned only when the app says so (src/turn.ts).
      UISupportedInterfaceOrientations: [
        'UIInterfaceOrientationPortrait',
        'UIInterfaceOrientationLandscapeLeft',
        'UIInterfaceOrientationLandscapeRight',
      ],
      // An iPad is used either way up, and its windows take any size.
      'UISupportedInterfaceOrientations~ipad': [
        'UIInterfaceOrientationPortrait',
        'UIInterfaceOrientationPortraitUpsideDown',
        'UIInterfaceOrientationLandscapeLeft',
        'UIInterfaceOrientationLandscapeRight',
      ],
      // A Yana server is the person's own, at an address they type, and at home it is often on plain http.
      // NSAllowsLocalNetworking stays out: with it, iOS ignores NSAllowsArbitraryLoads.
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: true },
      NSLocalNetworkUsageDescription: reasons.localNetwork,
      NSPhotoLibraryAddUsageDescription: reasons.photos,
      NSPhotoLibraryUsageDescription: reasons.photoLibrary,
      // Who chose a few photos is not asked again at each start.
      PHPhotoLibraryPreventAutomaticLimitedAccessAlert: true,
      ITSAppUsesNonExemptEncryption: false,
    },
    // The same as App Privacy in App Store Connect: Yana Cloud counts the traffic of remote access for each account.
    privacyManifests: {
      NSPrivacyCollectedDataTypes: [
        {
          NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeOtherUsageData',
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
        },
      ],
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
    // Two that Yana does not use: a library's, for following a location all the time (Google Play asks about it), and the
    // project template's, for drawing over other apps.
    blockedPermissions: ['android.permission.FOREGROUND_SERVICE_LOCATION', 'android.permission.SYSTEM_ALERT_WINDOW'],
    permissions: ['android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS'],
  },
  extra: { apns },
  plugins: [
    ['expo-build-properties', { android: { usesCleartextTraffic: true } }],
    ['expo-camera', { cameraPermission: reasons.camera, microphonePermission: reasons.microphone }],
    [
      'expo-font',
      {
        ios: { fonts: [FONT, ...arabicFonts.map(({ path }) => path)] },
        // Android takes a weight from a variable font only when it is told where each one is.
        android: {
          fonts: [
            {
              fontFamily: 'Rethink Sans',
              path: FONT,
              fontDefinitions: [400, 500, 600].map((weight) => ({ weight, axes: { wght: weight } })),
            },
            { fontFamily: 'IBM Plex Sans Arabic', fontDefinitions: arabicFonts },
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
      // Only for what a person dictates in the open app; plugins/capture.ts records while it is closed.
      { microphonePermission: reasons.microphone, enableBackgroundPlayback: false, enableBackgroundRecording: false },
    ],
    [
      'expo-quick-actions',
      {
        androidIcons: Object.fromEntries(
          ['chat', 'dictate'].map((name) => [
            `action_${name}`,
            { foregroundImage: `./assets/action-${name}.png`, backgroundColor: clarity.colors.light.canvas },
          ]),
        ),
      },
    ],
    [
      'expo-sharing',
      // What other apps may share to Yana.
      {
        ios: {
          enabled: true,
          activationRule: {
            supportsText: true,
            supportsWebUrlWithMaxCount: 1,
            supportsImageWithMaxCount: MESSAGE_FILES,
            supportsMovieWithMaxCount: MESSAGE_FILES,
            supportsFileWithMaxCount: MESSAGE_FILES,
          },
        },
        android: { enabled: true, singleShareMimeTypes: ['*/*'], multipleShareMimeTypes: ['*/*'] },
      },
    ],
    ['expo-local-authentication', { faceIDPermission: reasons.faceId }],
    ['expo-screen-orientation', { initialOrientation: 'PORTRAIT_UP' }],
    'expo-secure-store',
    [
      'expo-splash-screen',
      {
        image: `${LOGO}/yana-kite-color-light.png`,
        imageWidth: 84,
        backgroundColor: clarity.colors.light.canvas,
        dark: { image: `${LOGO}/yana-kite-color-dark.png`, backgroundColor: clarity.colors.dark.canvas },
      },
    ],
  ],
};

const widgets = withWidget(withFold(withHiddenRecents(withNotificationService(config, { words: pushTexts }))), {
  words: widgetTexts,
  apns,
});

export default withWatch(withLicenses(withCapture(widgets, { phrases })), { texts });
