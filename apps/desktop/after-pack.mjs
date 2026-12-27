import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// macOS asks whether Yana may use the local network, with a text of the app. Info.plist holds the English one; this
// writes that of every language of Yana into the app's language folders (es_419 is Spanish too), before it is signed.
export default function afterPack({ appOutDir, electronPlatformName, packager }) {
  if (electronPlatformName !== 'darwin') return;
  const resources = packager.getMacOsResourcesDir(appOutDir);
  for (const folder of readdirSync(resources).filter((name) => name.endsWith('.lproj'))) {
    const file = join(import.meta.dirname, '../web/src/locales', `${folder.split(/[_.]/)[0]}.json`);
    if (!existsSync(file)) continue;
    const { localNetwork } = JSON.parse(readFileSync(file, 'utf8')).mobile.permissions;
    writeFileSync(
      join(resources, folder, 'InfoPlist.strings'),
      `"NSLocalNetworkUsageDescription" = ${JSON.stringify(localNetwork)};\n`,
    );
  }
}
