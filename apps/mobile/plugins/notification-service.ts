/// <reference types="node" />
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type ConfigPlugin,
  withDangerousMod,
  withEntitlementsPlist,
  withInfoPlist,
  withXcodeProject,
} from 'expo/config-plugins';

const TARGET = 'NotificationService';
// The keychain group of the app and its extension. As the first of the app's groups, it is where expo-secure-store
// saves.
const KEYCHAIN = ['$(AppIdentifierPrefix)app.yana.shared'];

const plist = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${body}
</dict></plist>
`;

const infoPlist = (version: string, build: string) =>
  plist(`<key>CFBundleDisplayName</key><string>Yana</string>
<key>CFBundleExecutable</key><string>$(EXECUTABLE_NAME)</string>
<key>CFBundleIdentifier</key><string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
<key>CFBundleName</key><string>$(PRODUCT_NAME)</string>
<key>CFBundlePackageType</key><string>$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>${build}</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><true/></dict>
<key>NSExtension</key><dict>
  <key>NSExtensionPointIdentifier</key><string>com.apple.usernotifications.service</string>
  <key>NSExtensionPrincipalClass</key><string>$(PRODUCT_MODULE_NAME).NotificationService</string>
</dict>`);

const quoted = (text: string) => `"${text.replace(/["\\]/g, '\\$&')}"`;
const strings = (words: Record<string, string>) =>
  Object.entries(words)
    .map(([key, value]) => `${quoted(key)} = ${quoted(value)};\n`)
    .join('');

// Adds the iOS extension that writes a push's words (notification-service/NotificationService.swift). `words`: its
// texts in each language. The app has the same ones (app.config.ts), for a push that the extension did not get to: its
// `loc-key` is its kind. The file is not called Localizable.strings, as the project would take the app's for it.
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
  next = withDangerousMod(next, [
    'ios',
    (mod) => {
      const { projectRoot, platformProjectRoot } = mod.modRequest;
      const folder = join(platformProjectRoot, TARGET);
      mkdirSync(folder, { recursive: true });
      cpSync(join(projectRoot, 'plugins/notification-service', `${TARGET}.swift`), join(folder, `${TARGET}.swift`));
      writeFileSync(join(folder, 'Info.plist'), infoPlist(mod.version ?? '1.0', mod.ios?.buildNumber ?? '1'));
      writeFileSync(
        join(folder, `${TARGET}.entitlements`),
        plist(`<key>keychain-access-groups</key><array><string>${KEYCHAIN[0]}</string></array>`),
      );
      for (const [language, texts] of Object.entries(words)) {
        mkdirSync(join(folder, `${language}.lproj`), { recursive: true });
        writeFileSync(join(folder, `${language}.lproj`, 'Words.strings'), strings(texts));
      }
      return mod;
    },
  ]);
  return withXcodeProject(next, (mod) => {
    const project = mod.modResults;
    const appId = mod.ios?.bundleIdentifier;
    if (project.pbxTargetByName(TARGET)) return mod;
    // The library fails to add a target's dependency when the project has none yet.
    project.hash.project.objects.PBXTargetDependency ??= {};
    project.hash.project.objects.PBXContainerItemProxy ??= {};
    const target = project.addTarget(TARGET, 'app_extension', TARGET, `${appId}.${TARGET}`);
    const texts = Object.keys(words).map((language) => `${language}.lproj/Words.strings`);
    const files = [`${TARGET}.swift`, 'Info.plist', `${TARGET}.entitlements`, ...texts];
    const group = project.addPbxGroup(files, TARGET, TARGET);
    const main = project.getFirstProject().firstProject.mainGroup;
    project.addToPbxGroup(group.uuid, main);
    project.addBuildPhase([`${TARGET}.swift`], 'PBXSourcesBuildPhase', 'Sources', target.uuid);
    project.addBuildPhase(texts, 'PBXResourcesBuildPhase', 'Resources', target.uuid);
    project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid);
    for (const item of Object.values(project.pbxXCBuildConfigurationSection()) as {
      buildSettings?: Record<string, string>;
    }[]) {
      if (item.buildSettings?.PRODUCT_NAME !== `"${TARGET}"`) continue;
      Object.assign(item.buildSettings, {
        INFOPLIST_FILE: `${TARGET}/Info.plist`,
        CODE_SIGN_ENTITLEMENTS: `${TARGET}/${TARGET}.entitlements`,
        CODE_SIGN_STYLE: 'Automatic',
        ...(mod.ios?.appleTeamId && { DEVELOPMENT_TEAM: mod.ios.appleTeamId }),
        IPHONEOS_DEPLOYMENT_TARGET: '16.4',
        SWIFT_VERSION: '5.0',
        TARGETED_DEVICE_FAMILY: '"1,2"',
        SKIP_INSTALL: 'YES',
        GENERATE_INFOPLIST_FILE: 'NO',
      });
    }
    return mod;
  });
};
