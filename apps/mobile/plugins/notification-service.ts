import { type ConfigPlugin, withEntitlementsPlist, withInfoPlist } from 'expo/config-plugins';
import { KEYCHAIN, withExtension } from './extension.ts';

// Adds the iOS extension that writes a push's words (notification-service/NotificationService.swift). `words`: its
// texts in each language. The app has the same ones (app.config.ts), for a push that the extension did not get to: its
// `loc-key` is its kind.
export const withNotificationService: ConfigPlugin<{ words: Record<string, Record<string, string>> }> = (
  config,
  { words },
) => {
  let next = withInfoPlist(config, (mod) => {
    mod.modResults.CFBundleDevelopmentRegion = 'en';
    mod.modResults.NSUserActivityTypes = ['INSendMessageIntent'];
    return mod;
  });
  next = withEntitlementsPlist(next, (mod) => {
    mod.modResults['keychain-access-groups'] = KEYCHAIN;
    // A notification with its sender's picture, as an assistant's is.
    mod.modResults['com.apple.developer.usernotifications.communication'] = true;
    return mod;
  });
  return withExtension(next, {
    target: 'NotificationService',
    folder: 'plugins/notification-service',
    words,
    info: `<key>NSExtension</key><dict>
  <key>NSExtensionPointIdentifier</key><string>com.apple.usernotifications.service</string>
  <key>NSExtensionPrincipalClass</key><string>$(PRODUCT_MODULE_NAME).NotificationService</string>
</dict>`,
  });
};
