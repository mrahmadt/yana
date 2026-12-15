import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';

const kit = new URL('../', import.meta.url);
const read = (base, rel) => readFileSync(new URL(rel, base), 'utf8');

test('readme lists the kit', () => {
  const readme = read(kit, 'README.md');
  const skip = ['README.md', 'package.json', 'node_modules'];
  const entries = readdirSync(kit).filter((name) => !name.startsWith('.') && !skip.includes(name));
  for (const name of entries) {
    const shown = statSync(new URL(name, kit)).isDirectory() ? `${name}/` : name;
    assert.ok(readme.includes(shown), `README does not name ${shown}`);
  }
  assert.ok(readme.includes('node brand/scripts/build.mjs'), 'README lacks the build command');
  assert.ok(readme.includes('SIL Open Font License'), 'README lacks the font licence');
});
