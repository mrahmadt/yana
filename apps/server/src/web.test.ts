import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serveWeb } from './web';

const IMMUTABLE = 'public, max-age=31536000, s-maxage=86400, immutable';

// A web build as Vite writes it: hashed files in assets/ with .br and .gz beside them, and unhashed public files.
const BUILT = {
  'assets/index-BqPx5JBS.js': { body: 'console.log("yana");'.repeat(200), type: /^application\/javascript/ },
  'assets/index-lZvEBdG5.css': { body: 'body{color:red}'.repeat(200), type: /^text\/css/ },
  'assets/RethinkSans-VF-DKNCwTQx.ttf': { body: '\u0000\u0001font'.repeat(200), type: /^font\/ttf$/ },
};

// Files that sit in assets/ without being part of the build, as a dated release note or a hand-made data file.
const UNLISTED = ['assets/release-20261219.html', 'assets/schedule-20261219.js', 'assets/updates-20261219.json'];

// A picture of the build: hashed too, and without copies.
const PICTURE = 'assets/home-DQszp46x.png';

const LIST = [...Object.keys(BUILT).flatMap((name) => [name, `${name}.br`, `${name}.gz`]), PICTURE];

const servers: { dir: string; fastify: FastifyInstance }[] = [];

// `list` is the content of built-assets.json, or undefined for a build without one.
async function serveBuild(list: string | undefined) {
  const dir = mkdtempSync(join(tmpdir(), 'yana-web-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<script type="module" src="/assets/index-BqPx5JBS.js"></script>');
  writeFileSync(join(dir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(join(dir, 'assets/plain.js'), 'console.log("not versioned");');
  writeFileSync(join(dir, PICTURE), 'a picture');
  for (const name of UNLISTED) writeFileSync(join(dir, name), 'not from the build');
  for (const [name, { body }] of Object.entries(BUILT)) {
    writeFileSync(join(dir, name), body);
    writeFileSync(join(dir, `${name}.br`), brotliCompressSync(body));
    writeFileSync(join(dir, `${name}.gz`), gzipSync(body));
  }
  if (list !== undefined) writeFileSync(join(dir, 'built-assets.json'), list);
  const fastify = Fastify();
  await serveWeb(fastify, dir);
  servers.push({ dir, fastify });
  return fastify;
}

let fastify: FastifyInstance;

beforeAll(async () => {
  fastify = await serveBuild(JSON.stringify(LIST));
});

afterAll(async () => {
  for (const server of servers) {
    await server.fastify.close();
    rmSync(server.dir, { recursive: true, force: true });
  }
});

const get = (url: string, headers: Record<string, string> = {}, method: 'GET' | 'HEAD' = 'GET') =>
  fastify.inject({ method, url, headers });

function decode(encoding: string | undefined, body: Buffer) {
  if (encoding === 'br') return brotliDecompressSync(body).toString();
  if (encoding === 'gzip') return gunzipSync(body).toString();
  return body.toString();
}

describe('serveWeb', () => {
  it('keeps a hashed picture of the build for a year, as it is', async () => {
    const response = await get(`/${PICTURE}`, { 'accept-encoding': 'br' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.headers['cache-control']).toBe(IMMUTABLE);
  });

  it('sends each hashed build file in the encoding the client accepts, cached for a year', async () => {
    for (const [name, { body, type }] of Object.entries(BUILT)) {
      for (const encoding of ['br', 'gzip', 'identity']) {
        const response = await get(`/${name}`, { 'accept-encoding': encoding });
        expect(response.statusCode).toBe(200);
        expect(response.headers['content-type']).toMatch(type);
        expect(response.headers['content-encoding'] ?? 'identity').toBe(encoding);
        expect(response.headers.vary).toMatch(/accept-encoding/i);
        expect(response.headers['cache-control']).toBe(IMMUTABLE);
        expect(decode(response.headers['content-encoding'], response.rawPayload)).toBe(body);

        const head = await get(`/${name}`, { 'accept-encoding': encoding }, 'HEAD');
        expect(head.statusCode).toBe(200);
        expect(head.rawPayload.length).toBe(0);
        expect(head.headers['content-encoding']).toBe(response.headers['content-encoding']);
        expect(head.headers['content-length']).toBe(response.headers['content-length']);
        expect(head.headers['cache-control']).toBe(IMMUTABLE);

        const etag = String(response.headers.etag);
        const again = await get(`/${name}`, { 'accept-encoding': encoding, 'if-none-match': etag });
        expect(again.statusCode).toBe(304);
        expect(again.rawPayload.length).toBe(0);
        expect(again.headers['cache-control']).toBe(IMMUTABLE);
      }
    }
  });

  it('prefers Brotli, falls back to gzip and then to the original', async () => {
    const name = '/assets/index-BqPx5JBS.js';
    const cases = [
      ['gzip, deflate, br, zstd', 'br'],
      ['br;q=0, gzip', 'gzip'],
      ['*', 'gzip'],
      ['zstd', undefined],
      ['', undefined],
    ] as const;
    for (const [accept, encoding] of cases) {
      const response = await get(name, { 'accept-encoding': accept });
      expect(response.headers['content-encoding']).toBe(encoding);
      expect(decode(encoding, response.rawPayload)).toBe(BUILT['assets/index-BqPx5JBS.js'].body);
    }
    const none = await get(name);
    expect(none.headers['content-encoding']).toBeUndefined();
    expect(none.headers.vary).toMatch(/accept-encoding/i);
  });

  it('lets no frame of the page leave this server: a plugin’s view would carry off what it was given', async () => {
    for (const url of ['/', '/index.html', '/s/home'])
      expect((await get(url)).headers['content-security-policy']).toBe("frame-src 'self'");
  });

  it('makes the page, unversioned files and unknown addresses check back on every visit', async () => {
    for (const url of ['/', '/settings/account/about-you', '/favicon.svg', '/assets/plain.js']) {
      const response = await get(url, { 'accept-encoding': 'br, gzip' });
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-cache');
    }
    // A file from an earlier build is gone after an update: the page answers, and nothing is kept for long.
    for (const url of ['/assets/index-0ldBu1ld.js', '/assets/non-build-filename.js']) {
      const response = await get(url, { 'accept-encoding': 'br, gzip' });
      expect(response.headers['content-type']).toMatch(/^text\/html/);
      expect(response.headers['cache-control']).toBe('no-cache');
    }
    const page = await get('/', { 'accept-encoding': 'br, gzip' });
    expect(page.headers['content-type']).toMatch(/^text\/html/);
    expect(page.headers['content-encoding']).toBeUndefined();
    expect(page.body).toContain('/assets/index-BqPx5JBS.js');
    const etag = String(page.headers.etag);
    const again = await get('/', { 'if-none-match': etag });
    expect(again.statusCode).toBe(304);
    expect(again.headers['cache-control']).toBe('no-cache');
  });

  it('keeps for long only the files that the build lists', async () => {
    for (const url of [...UNLISTED.map((name) => `/${name}`), '/built-assets.json']) {
      const response = await get(url, { 'accept-encoding': 'br, gzip' });
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-cache');
    }
    // An older or hand-made build has no list, or a broken one, or one that names the page or data files.
    const pages = ['index.html', 'assets/release-20261219.html', 'assets/updates-20261219.json'];
    const lists = [undefined, '{', '{"assets/index-BqPx5JBS.js":true}', JSON.stringify(pages)];
    for (const list of lists) {
      const other = await serveBuild(list);
      for (const url of ['/assets/index-BqPx5JBS.js', '/', ...UNLISTED.map((name) => `/${name}`)]) {
        const response = await other.inject({ url, headers: { 'accept-encoding': 'br, gzip' } });
        expect(response.statusCode).toBe(200);
        expect(response.headers['cache-control']).toBe('no-cache');
      }
    }
  });

  it('leaves the API to its own answers', async () => {
    const response = await get('/api/unknown', { 'accept-encoding': 'br, gzip' });
    expect(response.statusCode).toBe(404);
    expect(response.headers['cache-control']).toBeUndefined();
  });
});
