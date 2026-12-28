/// <reference types="node" />
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { type ConfigPlugin, withDangerousMod, withXcodeProject } from 'expo/config-plugins';

// The keychain group of the app and its extensions. As the first of the app's groups, it is where expo-secure-store
// saves.
export const KEYCHAIN = ['$(AppIdentifierPrefix)app.yana.shared'];

const plist = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${body}
</dict></plist>
`;

const infoPlist = (version: string, build: string, more: string) =>
  plist(`<key>CFBundleDisplayName</key><string>Yana</string>
<key>CFBundleExecutable</key><string>$(EXECUTABLE_NAME)</string>
<key>CFBundleIdentifier</key><string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
<key>CFBundleName</key><string>$(PRODUCT_NAME)</string>
<key>CFBundlePackageType</key><string>$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>${build}</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><true/></dict>
${more}`);

const quoted = (text: string) => `"${text.replace(/["\\]/g, '\\$&')}"`;
const strings = (words: Record<string, string>) =>
  Object.entries(words)
    .map(([key, value]) => `${quoted(key)} = ${quoted(value)};\n`)
    .join('');

type Extension = {
  // Its name in Xcode, and of its Swift file in `folder`.
  target: string;
  folder: string;
  // The rest of its Info.plist, with its `NSExtension`, and of its entitlements.
  info: string;
  entitlements?: string;
  // Its texts in each language, in a file of its own name: the project takes two files of one name for the same.
  words: Record<string, Record<string, string>>;
  // Swift that it has in common with the app, by where it comes from.
  shared?: string[];
  // Files that the build writes: Swift by its name, and resources by their name and where they come from.
  swift?: Record<string, string>;
  resources?: Record<string, string>;
};

// Adds an extension of the iPhone app, which reads what the app saved in the keychain.
export const withExtension: ConfigPlugin<Extension> = (config, extension) => {
  const { target: name, words, shared = [], swift = {}, resources = {} } = extension;
  const next = withDangerousMod(config, [
    'ios',
    (mod) => {
      const { projectRoot, platformProjectRoot } = mod.modRequest;
      const folder = join(platformProjectRoot, name);
      mkdirSync(folder, { recursive: true });
      cpSync(join(projectRoot, extension.folder, `${name}.swift`), join(folder, `${name}.swift`));
      for (const file of shared) cpSync(join(projectRoot, file), join(folder, basename(file)));
      for (const [file, text] of Object.entries(swift)) writeFileSync(join(folder, file), text);
      for (const [file, from] of Object.entries(resources)) cpSync(join(projectRoot, from), join(folder, file));
      const info = infoPlist(mod.version ?? '1.0', mod.ios?.buildNumber ?? '1', extension.info);
      writeFileSync(join(folder, 'Info.plist'), info);
      writeFileSync(
        join(folder, `${name}.entitlements`),
        plist(
          `<key>keychain-access-groups</key><array><string>${KEYCHAIN[0]}</string></array>${extension.entitlements ?? ''}`,
        ),
      );
      for (const [language, texts] of Object.entries(words)) {
        mkdirSync(join(folder, `${language}.lproj`), { recursive: true });
        writeFileSync(join(folder, `${language}.lproj`, `${name}Words.strings`), strings(texts));
      }
      return mod;
    },
  ]);
  return withXcodeProject(next, (mod) => {
    const project = mod.modResults;
    const appId = mod.ios?.bundleIdentifier;
    if (project.pbxTargetByName(name)) return mod;
    // The library fails to add a target's dependency when the project has none yet.
    project.hash.project.objects.PBXTargetDependency ??= {};
    project.hash.project.objects.PBXContainerItemProxy ??= {};
    const target = project.addTarget(name, 'app_extension', name, `${appId}.${name}`);
    const sources = [`${name}.swift`, ...shared.map((file) => basename(file)), ...Object.keys(swift)];
    const bundled = [
      ...Object.keys(words).map((language) => `${language}.lproj/${name}Words.strings`),
      ...Object.keys(resources),
    ];
    // Without its Info.plist: every extension's would be the same file to the library, and Xcode 27 opens no project
    // with a file in two groups. The build finds it with INFOPLIST_FILE.
    const group = project.addPbxGroup([...sources, `${name}.entitlements`, ...bundled], name, name);
    const main = project.getFirstProject().firstProject.mainGroup;
    project.addToPbxGroup(group.uuid, main);
    project.addBuildPhase(sources, 'PBXSourcesBuildPhase', 'Sources', target.uuid);
    project.addBuildPhase(bundled, 'PBXResourcesBuildPhase', 'Resources', target.uuid);
    project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid);
    for (const item of Object.values(project.pbxXCBuildConfigurationSection()) as {
      buildSettings?: Record<string, string>;
    }[]) {
      if (item.buildSettings?.PRODUCT_NAME !== `"${name}"`) continue;
      Object.assign(item.buildSettings, {
        INFOPLIST_FILE: `${name}/Info.plist`,
        CODE_SIGN_ENTITLEMENTS: `${name}/${name}.entitlements`,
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
