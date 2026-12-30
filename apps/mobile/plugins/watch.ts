/// <reference types="node" />
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ConfigPlugin, IOSConfig, withDangerousMod, withXcodeProject } from 'expo/config-plugins';
import { clarity } from '../../../packages/design/generated/clarity.native.ts';
import type en from '../../web/src/locales/en.json';
import { icons } from './watch/icons.ts';

const name = 'YanaWatch';
const widget = 'YanaKite';
const fonts = ['RethinkSans-VF.ttf', 'IBMPlexSansArabic-Regular.ttf'];
const colors = clarity.colors.dark;
const color = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return `Color(.sRGB, red: ${r}/255, green: ${g}/255, blue: ${b}/255)`;
};

type Texts = Record<string, typeof en>;
const style = (texts: Texts, kites: string[]) => `import SwiftUI

enum WatchStyle {
  static let kites: Set<String> = ${JSON.stringify(kites)}
  static let canvas = ${color(colors.canvas)}
  static let ink = ${color(colors.ink)}
  static let tonal = ${color(clarity.buttons.dark.tonal.rest.fill)}
  static let muted = ${color(colors['ink-muted'])}
  static let separator = ${color(colors.separator)}
  static let success = ${color(colors.success)}
  static let warning = ${color(colors.warning)}
  static let warningSoft = ${color(colors['warning-soft'])}
  static let information = ${color(colors.information)}
  static let informationSoft = ${color(colors['information-soft'])}
  static let danger = ${color(colors.danger)}
  static let action = ${color(clarity.buttons.dark.primary.rest.fill)}
  static let onAction = ${color(clarity.buttons.dark.primary.rest.ink)}
  static let height: CGFloat = ${clarity.control['native-height']}
  static let touch: CGFloat = ${clarity.control['touch-target']}
  static let icon: CGFloat = ${clarity.space[4]}
  static let metadata: CGFloat = ${clarity.text.metadata.fontSize}
  static let badge: CGFloat = ${clarity.text.label.lineHeight}
  static let rowText: CGFloat = ${clarity.space[6] + clarity.space[4]}
  static let mic: CGFloat = ${clarity.space[6] + clarity.space[1]}
  static let symbol: CGFloat = ${clarity.space[5]}
  static let inset: CGFloat = ${clarity.space[0]}
  static let heading: CGFloat = ${clarity.text['section-title'].fontSize}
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

const info = { version: 1, author: 'xcode' };
function imageSet(catalog: string, asset: string, filename: string, scale?: string) {
  const set = join(catalog, `${asset}.imageset`);
  mkdirSync(set, { recursive: true });
  writeFileSync(
    join(set, 'Contents.json'),
    JSON.stringify({ images: [{ filename, idiom: 'universal', scale }], info }),
  );
  return join(set, filename);
}

function artwork(root: string, folder: string, face: string) {
  // WidgetKit checks the bitmap before SwiftUI scales it. Compile both marks at
  // a small size, retaining the brand viewBox and its aspect ratio.
  const side = clarity.space[5];
  const catalog = join(face, 'FaceAssets.xcassets');
  mkdirSync(catalog, { recursive: true });
  writeFileSync(join(catalog, 'Contents.json'), JSON.stringify({ info }));
  for (const [asset, variant] of Object.entries({ FaceColor: 'color-dark', FaceMono: 'mono-white' })) {
    const svg = readFileSync(join(root, `../../brand/logo/svg/yana-kite-${variant}.svg`), 'utf8');
    writeFileSync(
      imageSet(catalog, asset, 'Kite.svg'),
      svg.replace(/width="[^"]+" height="[^"]+"/, `width="${side}" height="${side}"`),
    );
  }

  const watch = join(folder, 'WatchAssets.xcassets');
  for (const [asset, paths] of Object.entries(icons)) {
    writeFileSync(
      imageSet(watch, asset, `${asset}.svg`),
      `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 24 24"
        fill="none" stroke="${colors.ink}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`,
    );
  }
  const source = join(root, '../../brand/assistants/png-small');
  const kites = readdirSync(source)
    .filter((file) => file.endsWith('.png'))
    .sort();
  return kites.map((file) => {
    const key = file.slice(0, -4);
    copyFileSync(join(source, file), imageSet(watch, `kite-${key}`, file, '2x'));
    return key;
  });
}

// A single watchOS application, embedded in the iPhone app. The Watch has a private keychain and
// uses the system's HTTPS trust. It does not inherit any of the phone extensions' entitlements.
export const withWatch: ConfigPlugin<{ texts: Texts }> = (config, { texts }) => {
  const written = withDangerousMod(config, [
    'ios',
    (mod) => {
      const { projectRoot, platformProjectRoot } = mod.modRequest;
      const folder = join(platformProjectRoot, name);
      const source = join(projectRoot, 'plugins/watch');
      const face = join(platformProjectRoot, widget);
      const scheme = `${mod.ios?.bundleIdentifier}.watchkitapp`;
      mkdirSync(face, { recursive: true });
      copyFileSync(join(source, 'kite', `${widget}.swift`), join(face, `${widget}.swift`));
      writeFileSync(
        join(face, 'Info.plist'),
        `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>NSExtension</key><dict>
<key>NSExtensionPointIdentifier</key><string>com.apple.widgetkit-extension</string>
</dict>
<key>TellURL</key><string>${scheme}://tell</string>
</dict></plist>`,
      );
      const icon = join(folder, 'WatchAssets.xcassets/AppIcon.appiconset');
      mkdirSync(icon, { recursive: true });
      copyFileSync(join(projectRoot, '../../brand/app-icons/ios/AppIcon-1024.png'), join(icon, 'Icon.png'));
      writeFileSync(
        join(icon, 'Contents.json'),
        JSON.stringify({
          images: [{ filename: 'Icon.png', idiom: 'universal', platform: 'watchos', size: '1024x1024' }],
          info,
        }),
      );
      for (const file of sources(projectRoot)) copyFileSync(join(source, file), join(folder, file));
      writeFileSync(join(folder, 'Style.swift'), style(texts, artwork(projectRoot, folder, face)));
      // Distinct paths keep the Xcode project generator from reusing the widget's file references.
      for (const font of fonts)
        copyFileSync(join(projectRoot, '../../packages/design/fonts', font), join(folder, `Watch-${font}`));
      for (const [lang, t] of Object.entries(texts)) {
        const labels = join(face, `${lang}.lproj`);
        mkdirSync(labels, { recursive: true });
        writeFileSync(
          join(labels, 'Kite.strings'),
          `"tell" = ${JSON.stringify(t.mobile.watch.tell)};\n"shortcut" = ${JSON.stringify(t.mobile.watch.shortcut)};\n`,
        );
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
<key>CFBundleURLTypes</key><array><dict>
<key>CFBundleURLSchemes</key><array><string>${scheme}</string></array>
</dict></array>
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
    // Let the generator attach the dependency and PlugIns phase to the Watch before
    // selecting the modern product types (SwiftUI app and WidgetKit extension).
    const kite = project.addTarget(widget, 'watch2_extension', widget, `${phone}.watchkitapp.kite`);
    target.pbxNativeTarget.productType = '"com.apple.product-type.application"';
    kite.pbxNativeTarget.productType = '"com.apple.product-type.app-extension"';
    const labels = Object.keys(texts).map((lang) => `${lang}.lproj/Kite.strings`);
    const artwork = ['FaceAssets.xcassets', ...labels];
    const widgetGroup = project.addPbxGroup([`${widget}.swift`, ...artwork], widget, widget);
    project.addToPbxGroup(widgetGroup.uuid, project.getFirstProject().firstProject.mainGroup);
    project.addBuildPhase([`${widget}.swift`], 'PBXSourcesBuildPhase', 'Sources', kite.uuid);
    project.addBuildPhase(artwork, 'PBXResourcesBuildPhase', 'Resources', kite.uuid);
    project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', kite.uuid);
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
    for (const item of [target, kite]) {
      const list = item.pbxNativeTarget.buildConfigurationList;
      for (const [, configuration] of IOSConfig.XcodeUtils.getBuildConfigurationsForListId(project, list)) {
        Object.assign(configuration.buildSettings, {
          CODE_SIGN_STYLE: 'Automatic',
          ...(mod.ios?.appleTeamId && { DEVELOPMENT_TEAM: mod.ios.appleTeamId }),
          SDKROOT: 'watchos',
          SUPPORTED_PLATFORMS: '"watchos watchsimulator"',
          TARGETED_DEVICE_FAMILY: '4',
          WATCHOS_DEPLOYMENT_TARGET: '11.0',
          SWIFT_VERSION: '5.0',
          GENERATE_INFOPLIST_FILE: 'YES',
          ...(item === target
            ? {
                ASSETCATALOG_COMPILER_APPICON_NAME: 'AppIcon',
                INFOPLIST_FILE: `${name}/Info.plist`,
                INFOPLIST_KEY_WKApplication: 'YES',
                INFOPLIST_KEY_WKCompanionAppBundleIdentifier: phone,
              }
            : {
                APPLICATION_EXTENSION_API_ONLY: 'YES',
                INFOPLIST_FILE: `${widget}/Info.plist`,
              }),
          INFOPLIST_KEY_CFBundleDisplayName: `"${mod.name}"`,
          CURRENT_PROJECT_VERSION: mod.ios?.buildNumber ?? '1',
          MARKETING_VERSION: mod.version,
          SKIP_INSTALL: 'YES',
        });
      }
    }
    return mod;
  });
};

const sources = (root: string) =>
  readdirSync(join(root, 'plugins/watch'))
    .filter((file) => file.endsWith('.swift'))
    .sort();
