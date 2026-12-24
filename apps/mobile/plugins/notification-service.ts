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
// texts and those of the push itself (its `loc-key` is its kind), from en.json.
export const withNotificationService: ConfigPlugin<{ words: Record<string, string> }> = (config, { words }) => {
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
      const { projectRoot, platformProjectRoot, projectName = 'Yana' } = mod.modRequest;
      const folder = join(platformProjectRoot, TARGET);
      mkdirSync(folder, { recursive: true });
      cpSync(join(projectRoot, 'plugins/notification-service', `${TARGET}.swift`), join(folder, `${TARGET}.swift`));
      writeFileSync(join(folder, 'Info.plist'), infoPlist(mod.version ?? '1.0', mod.ios?.buildNumber ?? '1'));
      writeFileSync(
        join(folder, `${TARGET}.entitlements`),
        plist(`<key>keychain-access-groups</key><array><string>${KEYCHAIN[0]}</string></array>`),
      );
      // The same texts for both: the app's copy names a push that the extension could not reach a server for.
      for (const place of [folder, join(platformProjectRoot, projectName)])
        writeFileSync(join(place, 'Localizable.strings'), strings(words));
      return mod;
    },
  ]);
  return withXcodeProject(next, (mod) => {
    const project = mod.modResults;
    const appName = mod.modRequest.projectName ?? 'Yana';
    const appId = mod.ios?.bundleIdentifier;
    if (project.pbxTargetByName(TARGET)) return mod;
    // The library fails to add a target's dependency when the project has none yet.
    project.hash.project.objects.PBXTargetDependency ??= {};
    project.hash.project.objects.PBXContainerItemProxy ??= {};
    const target = project.addTarget(TARGET, 'app_extension', TARGET, `${appId}.${TARGET}`);
    const files = [`${TARGET}.swift`, 'Info.plist', `${TARGET}.entitlements`, 'Localizable.strings'];
    const group = project.addPbxGroup(files, TARGET, TARGET);
    const main = project.getFirstProject().firstProject.mainGroup;
    project.addToPbxGroup(group.uuid, main);
    project.addBuildPhase([`${TARGET}.swift`], 'PBXSourcesBuildPhase', 'Sources', target.uuid);
    project.addBuildPhase(['Localizable.strings'], 'PBXResourcesBuildPhase', 'Resources', target.uuid);
    project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid);
    // The app's own copy of the texts.
    const appTarget = project.findTargetKey(appName) ?? project.getFirstTarget().uuid;
    project.addResourceFile(
      `${appName}/Localizable.strings`,
      { target: appTarget },
      project.findPBXGroupKey({ name: appName }),
    );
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
        TARGETED_DEVICE_FAMILY: '"1"',
        SKIP_INSTALL: 'YES',
        GENERATE_INFOPLIST_FILE: 'NO',
      });
    }
    return mod;
  });
};
