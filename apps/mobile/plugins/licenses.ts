/// <reference types="node" />
import { copyFileSync, mkdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { type ConfigPlugin, IOSConfig, withDangerousMod, withXcodeProject } from 'expo/config-plugins';

const FILES = ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.txt'];
const source = (projectRoot: string, name: string) => join(projectRoot, '../..', name);

// Puts Yana's license and those of the packages it uses inside the app.
export const withLicenses: ConfigPlugin = (config) => {
  const next = withDangerousMod(config, [
    'android',
    (mod) => {
      const { projectRoot, platformProjectRoot } = mod.modRequest;
      const assets = join(platformProjectRoot, 'app/src/main/assets');
      mkdirSync(assets, { recursive: true });
      for (const name of FILES) copyFileSync(source(projectRoot, name), join(assets, name));
      return mod;
    },
  ]);
  return withXcodeProject(next, (mod) => {
    const { projectRoot, platformProjectRoot } = mod.modRequest;
    IOSConfig.XcodeUtils.ensureGroupRecursively(mod.modResults, 'Resources');
    for (const name of FILES) {
      IOSConfig.XcodeUtils.addResourceFileToGroup({
        filepath: relative(platformProjectRoot, source(projectRoot, name)),
        groupName: 'Resources',
        project: mod.modResults,
        isBuildFile: true,
      });
    }
    return mod;
  });
};
