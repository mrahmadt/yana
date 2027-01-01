import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
let outDir: string;

beforeAll(async () => {
  outDir = mkdtempSync(join(tmpdir(), 'yana-web-build-'));
  await build({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'silent', build: { outDir } });
}, 120_000);

afterAll(() => rmSync(outDir, { recursive: true, force: true }));

describe('web build', () => {
  it('writes Brotli and gzip copies of the hashed scripts, styles and fonts beside the originals', () => {
    const files = readdirSync(join(outDir, 'assets'));
    const originals = files.filter((name) => /\.(js|css|ttf)$/.test(name));
    expect(originals.some((name) => name.endsWith('.js'))).toBe(true);
    expect(originals.some((name) => name.endsWith('.css'))).toBe(true);
    expect(originals.some((name) => name.endsWith('.ttf'))).toBe(true);
    for (const name of originals) {
      expect(name).toMatch(/-[\w-]{8}\.\w+$/);
      const original = readFileSync(join(outDir, 'assets', name));
      expect(brotliDecompressSync(readFileSync(join(outDir, 'assets', `${name}.br`))).equals(original)).toBe(true);
      expect(gunzipSync(readFileSync(join(outDir, 'assets', `${name}.gz`))).equals(original)).toBe(true);
    }
    expect(files.filter((name) => /\.(br|gz)$/.test(name)).length).toBe(originals.length * 2);
  });

  it('lists exactly the hashed files and their copies, for the server to cache', () => {
    const files = readdirSync(join(outDir, 'assets')).map((name) => `assets/${name}`);
    for (const name of files) expect(name).toMatch(/^assets\/[^/]+-[\w-]{8}\.((js|css|ttf)(\.br|\.gz)?|png)$/);
    // The pictures of the Ideas page are files of their own, without copies.
    expect(files.filter((name) => name.endsWith('.png')).length).toBeGreaterThan(50);
    const list = JSON.parse(readFileSync(join(outDir, 'built-assets.json'), 'utf8'));
    expect([...list].sort()).toEqual(files.sort());
  });

  it('leaves the page and the public files as they are', () => {
    for (const name of ['index.html', 'favicon.svg', 'favicon.ico', 'apple-touch-icon.png']) {
      expect(existsSync(join(outDir, name))).toBe(true);
      expect(existsSync(join(outDir, `${name}.br`))).toBe(false);
      expect(existsSync(join(outDir, `${name}.gz`))).toBe(false);
    }
  });
});
