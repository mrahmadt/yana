/// <reference types="node" />
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ConfigPlugin, IOSConfig, withDangerousMod, withXcodeProject } from 'expo/config-plugins';
import { clarity } from '../../../packages/design/generated/clarity.native.ts';
import type en from '../../web/src/locales/en.json';

const name = 'YanaWatch';
const fonts = ['RethinkSans-VF.ttf', 'IBMPlexSansArabic-Regular.ttf'];
const colors = clarity.colors.dark;
const color = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return `Color(.sRGB, red: ${r}/255, green: ${g}/255, blue: ${b}/255)`;
};

type Texts = Record<string, typeof en>;
const style = (texts: Texts) => `import SwiftUI

enum WatchStyle {
  static let canvas = ${color(colors.canvas)}
  static let ink = ${color(colors.ink)}
  static let panel = ${color(colors.panel)}
  static let muted = ${color(colors['ink-muted'])}
  static let border = ${color(colors['control-border'])}
  static let danger = ${color(colors.danger)}
  static let action = ${color(clarity.buttons.dark.primary.rest.fill)}
  static let onAction = ${color(clarity.buttons.dark.primary.rest.ink)}
  static let height: CGFloat = ${clarity.control['touch-target']}
  static let radius: CGFloat = ${clarity.radius.control}
  static let gap: CGFloat = ${clarity.space[1]}
  static let gutter: CGFloat = ${clarity.gutter.compact}
  static let size: CGFloat = ${clarity.text.body.fontSize}
  static let small: CGFloat = ${clarity.text.supporting.fontSize}
  static let words: [String: [String: String]] = [
${Object.entries(texts)
  .map(([lang, t]) => {
    const words = Object.entries(t.mobile.watch).map(([key, text]) => `      "${key}": ${JSON.stringify(text)},`);
    return `    "${lang}": [\n${words.join('\n')}\n    ],`;
  })
  .join('\n')}
  ]
}
`;

// A single watchOS application, embedded in the iPhone app. The Watch has a private keychain and
// uses the system's HTTPS trust. It does not inherit any of the phone extensions' entitlements.
export const withWatch: ConfigPlugin<{ texts: Texts }> = (config, { texts }) => {
  const written = withDangerousMod(config, [
    'ios',
    (mod) => {
      const { projectRoot, platformProjectRoot } = mod.modRequest;
      const folder = join(platformProjectRoot, name);
      const source = join(projectRoot, 'plugins/watch');
      const icon = join(folder, 'WatchAssets.xcassets/AppIcon.appiconset');
      mkdirSync(icon, { recursive: true });
      copyFileSync(join(projectRoot, '../../brand/app-icons/ios/AppIcon-1024.png'), join(icon, 'Icon.png'));
      writeFileSync(
        join(icon, 'Contents.json'),
        JSON.stringify({
          images: [{ filename: 'Icon.png', idiom: 'universal', platform: 'watchos', size: '1024x1024' }],
          info: { version: 1, author: 'xcode' },
        }),
      );
      for (const file of sources(projectRoot)) copyFileSync(join(source, file), join(folder, file));
      writeFileSync(join(folder, 'Style.swift'), style(texts));
      // Distinct paths keep the Xcode project generator from reusing the widget's file references.
      for (const font of fonts)
        copyFileSync(join(projectRoot, '../../packages/design/fonts', font), join(folder, `Watch-${font}`));
      for (const [lang, t] of Object.entries(texts)) {
        const strings = join(folder, 'Permissions', `${lang}.lproj`);
        mkdirSync(strings, { recursive: true });
        writeFileSync(
          join(strings, 'InfoPlist.strings'),
          `"NSLocalNetworkUsageDescription" = ${JSON.stringify(t.mobile.permissions.localNetwork)};\n`,
        );
      }
      writeFileSync(
        join(folder, 'Info.plist'),
        `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>UIAppFonts</key><array>${fonts.map((f) => `<string>Watch-${f}</string>`).join('')}</array>
<key>NSLocalNetworkUsageDescription</key><string>${texts.en?.mobile.permissions.localNetwork}</string>
</dict></plist>`,
      );
      return mod;
    },
  ]);
  return withXcodeProject(written, (mod) => {
    const project = mod.modResults;
    if (project.pbxTargetByName(name)) return mod;
    const phone = mod.ios?.bundleIdentifier;
    project.hash.project.objects.PBXTargetDependency ??= {};
    project.hash.project.objects.PBXContainerItemProxy ??= {};
    const target = project.addTarget(name, 'watch2_app', name, `${phone}.watchkitapp`);
    // Use the Watch copy phase, with the executable in the app itself.
    target.pbxNativeTarget.productType = '"com.apple.product-type.application"';
    const files = [...sources(mod.modRequest.projectRoot), 'Style.swift'];
    const resources = [
      ...fonts.map((font) => `Watch-${font}`),
      ...Object.keys(texts).map((lang) => `Permissions/${lang}.lproj/InfoPlist.strings`),
      'WatchAssets.xcassets',
    ];
    const group = project.addPbxGroup([...files, ...resources], name, name);
    project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);
    project.addBuildPhase(files, 'PBXSourcesBuildPhase', 'Sources', target.uuid);
    project.addBuildPhase(resources, 'PBXResourcesBuildPhase', 'Resources', target.uuid);
    project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid);
    const list = target.pbxNativeTarget.buildConfigurationList;
    for (const [, configuration] of IOSConfig.XcodeUtils.getBuildConfigurationsForListId(project, list)) {
      Object.assign(configuration.buildSettings, {
        CODE_SIGN_STYLE: 'Automatic',
        ...(mod.ios?.appleTeamId && { DEVELOPMENT_TEAM: mod.ios.appleTeamId }),
        SDKROOT: 'watchos',
        SUPPORTED_PLATFORMS: '"watchos watchsimulator"',
        TARGETED_DEVICE_FAMILY: '4',
        WATCHOS_DEPLOYMENT_TARGET: '11.0',
        SWIFT_VERSION: '5.0',
        ASSETCATALOG_COMPILER_APPICON_NAME: 'AppIcon',
        GENERATE_INFOPLIST_FILE: 'YES',
        INFOPLIST_FILE: `${name}/Info.plist`,
        INFOPLIST_KEY_WKApplication: 'YES',
        INFOPLIST_KEY_WKCompanionAppBundleIdentifier: phone,
        INFOPLIST_KEY_CFBundleDisplayName: `"${mod.name}"`,
        CURRENT_PROJECT_VERSION: mod.ios?.buildNumber ?? '1',
        MARKETING_VERSION: mod.version,
        SKIP_INSTALL: 'YES',
      });
    }
    return mod;
  });
};

const sources = (root: string) =>
  readdirSync(join(root, 'plugins/watch'))
    .filter((file) => file.endsWith('.swift'))
    .sort();
