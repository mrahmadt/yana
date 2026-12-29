/// <reference types="node" />
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { type ConfigPlugin, IOSConfig, withDangerousMod, withInfoPlist, withXcodeProject } from 'expo/config-plugins';

const FOLDER = 'plugins/capture';
const swift = (names: string[]) => names.map((name) => `${FOLDER}/${name}.swift`);
// The widget extension has these too (plugins/widget.ts).
export const CAPTURE_SHARED = swift(['CaptureActivity', 'CaptureIntent', 'CaptureTarget']);
const sources = [...CAPTURE_SHARED, ...swift(['CaptureSession', 'CaptureShortcuts'])];
const { addBuildSourceFileToGroup, addResourceFileToGroup, ensureGroupRecursively, getProjectName } =
  IOSConfig.XcodeUtils;

// Adds "Tell Yana" to the iPhone app: a note that the person speaks while Yana stays closed. In the app itself and not
// in a module, as iOS looks for an app's shortcuts there. `phrases`: what the person says to Siri, in each language.
export const withCapture: ConfigPlugin<{ phrases: Record<string, string> }> = (config, { phrases }) => {
  const listed = withInfoPlist(config, (mod) => {
    mod.modResults.NSSupportsLiveActivities = true;
    // The microphone, while the app is closed.
    mod.modResults.UIBackgroundModes = [...new Set([...(mod.modResults.UIBackgroundModes ?? []), 'audio'])];
    return mod;
  });
  const written = withDangerousMod(listed, [
    'ios',
    (mod) => {
      const { projectRoot, platformProjectRoot } = mod.modRequest;
      const app = join(platformProjectRoot, getProjectName(projectRoot));
      for (const file of sources) cpSync(join(projectRoot, file), join(app, basename(file)));
      for (const [language, phrase] of Object.entries(phrases)) {
        const folder = join(app, 'Supporting', `${language}.lproj`);
        mkdirSync(folder, { recursive: true });
        // By the phrase in CaptureShortcuts.swift. iOS puts the app's name in, and takes no phrase without it.
        const said = phrase.replace('Yana', `\${applicationName}`).replace(/["\\]/g, '\\$&');
        writeFileSync(join(folder, 'AppShortcuts.strings'), `"Tell \${applicationName}" = "${said}";\n`);
      }
      return mod;
    },
  ]);
  return withXcodeProject(written, (mod) => {
    const project = mod.modResults;
    const name = getProjectName(mod.modRequest.projectRoot);
    for (const file of sources)
      addBuildSourceFileToGroup({ filepath: `${name}/${basename(file)}`, groupName: name, project });
    for (const language of Object.keys(phrases)) {
      const groupName = `${name}/Supporting/${language}.lproj`;
      ensureGroupRecursively(project, groupName);
      addResourceFileToGroup({
        filepath: `${language}.lproj/AppShortcuts.strings`,
        groupName,
        project,
        isBuildFile: true,
      });
    }
    return mod;
  });
};
