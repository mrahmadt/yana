// Writes THIRD_PARTY_NOTICES.txt: the packages, fonts and skills that Yana gives to people, with their licenses. Run it
// on Linux (x64), after a change of dependencies:  pnpm install && node scripts/third-party-notices.mjs
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
// The web app is built from its devDependencies; these ones only build or check it.
const TOOLS = /^(@types\/|@vitejs\/|vite$|i18next-cli$)/;
const read = (file) =>
  readFileSync(file, 'utf8')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
const json = (folder) => JSON.parse(read(join(folder, 'package.json')));

function find(name, from) {
  for (let folder = from; ; folder = dirname(folder)) {
    const found = join(folder, 'node_modules', name);
    if (existsSync(join(found, 'package.json'))) return realpathSync(found);
    if (folder === dirname(folder)) return undefined;
  }
}

const seen = new Set();
const packages = new Map();
function add(names, from, optional = {}) {
  for (const name of names) {
    const folder = find(name, from);
    if (!folder) {
      // Made for another kind of machine.
      if (name in optional) continue;
      throw new Error(`${name}, which ${from} needs, is not installed. Run pnpm install.`);
    }
    if (seen.has(folder)) continue;
    seen.add(folder);
    const about = json(folder);
    if (!about.name.startsWith('@app/')) packages.set(`${about.name} ${about.version}`, { folder, about });
    const { dependencies = {}, optionalDependencies = {} } = about;
    add(Object.keys({ ...dependencies, ...optionalDependencies }), folder, optionalDependencies);
  }
}
for (const app of ['server', 'computers', 'desktop', 'mobile', 'web']) {
  const folder = join(ROOT, 'apps', app);
  const { dependencies = {}, devDependencies = {} } = json(folder);
  add(Object.keys(dependencies), folder);
  if (app === 'web')
    add(
      Object.keys(devDependencies).filter((name) => !TOOLS.test(name)),
      folder,
    );
  if (app === 'desktop') add(['electron'], folder);
}

// The same text is written once, under everything that has it.
const texts = new Map();
const put = (text, name) => texts.set(text, [...(texts.get(text) ?? []), name]);
for (const [name, { folder, about }] of packages) {
  const declared = about.license ?? about.licenses;
  const license =
    typeof declared === 'string'
      ? declared
      : [declared]
          .flat()
          .map((one) => one?.type ?? 'not stated')
          .join(', ');
  const files = readdirSync(folder, { withFileTypes: true })
    .filter((file) => file.isFile() && /^(licen[sc]e|copying|notice)/i.test(file.name))
    .map((file) => read(join(folder, file.name)).trim());
  const author = typeof about.author === 'string' ? about.author : about.author?.name;
  put(
    files.join('\n\n') ||
      `No license text comes with the package. Its package.json says: ${license}${author ? `, by ${author}` : ''}.`,
    `${name} (${license})`,
  );
}
const FONTS = join(ROOT, 'packages/design/fonts');
for (const file of readdirSync(FONTS).filter((name) => name.endsWith('-OFL.txt'))) {
  put(read(join(FONTS, file)).trim(), `${file.replace('-OFL.txt', '')}, a font (OFL-1.1)`);
}
put(
  read(join(ROOT, 'apps/computers/image/skills/LICENSE.txt')).trim(),
  "Skills of github.com/anthropics/skills, changed for Yana, in the assistants' computers (Apache-2.0)",
);
put(
  read(join(ROOT, 'apps/web/src/components/card-logos/LICENSE.txt')).trim(),
  'Logos of payment cards of github.com/aaronfagan/svg-credit-card-payment-icons, cropped for Yana (Apache-2.0)',
);

const order = (a, b) => (a < b ? -1 : 1);
const parts = [...texts].map(([text, names]) => `${names.sort(order).join('\n')}\n\n${text}\n`).sort(order);
const line = `\n${'='.repeat(80)}\n\n`;
const intro = `Yana includes the work of other people, listed here with their licenses.
Written by scripts/third-party-notices.mjs.\n`;
writeFileSync(join(ROOT, 'THIRD_PARTY_NOTICES.txt'), [intro, ...parts].join(line));
console.log(`${packages.size} packages, ${texts.size} license texts`);
