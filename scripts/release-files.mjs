// Makes the files of a release from those of this repository. Used by scripts/release.sh:
//   compose <version> <server> <computers> <computer>       compose.yaml; the images, each with its digest
//   manifest <version> <computer> <tree> <rules> [<file>]   yana-release.json; <file>: that of the release before
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

// compose.yaml with the release's images instead of `build:`, and its version for the next update to read.
export function releaseCompose(source, version, images) {
  let text = source
    .replace(/^#.*\n/, `# Yana ${version}: run \`./install.sh\`; to update, \`./install.sh update\`.\n`)
    .replace(/^name: yana$/m, `name: yana\nx-yana-version: "${version}"`)
    .replace(/^ +build: .*\n/gm, '')
    .replace('YANA_INSTALL: source', 'YANA_INSTALL: release');
  for (const [name, image] of Object.entries(images)) text = text.replaceAll(`${name}:local`, image);
  if (!text.includes('x-yana-version:') || !text.includes('YANA_INSTALL: release') || /:local\b|^ +build:/m.test(text))
    throw new Error('compose.yaml has something that scripts/release-files.mjs does not know');
  return text;
}

// What a server needs to know about a release before it installs it. `since`: the version in which the computers' image or
// the firewall rules last changed, since an older server has to do more for this update. `tree` and `hash` tell the next
// release whether they changed.
export function releaseManifest(version, { image, tree, rules }, before) {
  return {
    format: 1,
    version,
    computers: { image, tree, since: before?.computers.tree === tree ? before.computers.since : version },
    rules: { hash: rules, since: before?.rules.hash === rules ? before.rules.since : version },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [, , what, version, ...args] = process.argv;
  if (what === 'compose') {
    const source = readFileSync(fileURLToPath(new URL('../compose.yaml', import.meta.url)), 'utf8');
    const [server, computers, computer] = args;
    process.stdout.write(
      releaseCompose(source, version, {
        'yana-server': server,
        'yana-computers': computers,
        'yana-computer': computer,
      }),
    );
  } else {
    const [image, tree, rules, file] = args;
    const before = file ? JSON.parse(readFileSync(file, 'utf8')) : null;
    process.stdout.write(`${JSON.stringify(releaseManifest(version, { image, tree, rules }, before), null, 2)}\n`);
  }
}
