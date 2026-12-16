import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPublicAddress, readableText, readPage } from './page';

const ARTICLE = `<!doctype html><html><head><title>Kites of Riyadh</title></head><body>
<nav>Home · News · Shop · Sign in</nav>
<article><h1>Kites of Riyadh</h1>${'<p>Every spring the families of Riyadh fly kites in the open desert north of the city, and the sky fills with colour. '.repeat(8)}</p></article>
<footer>Copyright · Privacy · Terms</footer></body></html>`;

let server: Server;
let base = '';
beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url ?? '/';
    if (path === '/article') {
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end(ARTICLE);
    } else if (path === '/gzip') {
      response.setHeader('content-type', 'text/plain');
      response.setHeader('content-encoding', 'gzip');
      response.end(gzipSync('Hello in gzip'));
    } else if (path === '/json') {
      response.setHeader('content-type', 'application/json');
      response.end('{"version":"26.15.0"}');
    } else if (path === '/pdf') {
      response.setHeader('content-type', 'application/pdf');
      response.end('%PDF-1.7');
    } else if (path === '/moved') {
      response.statusCode = 302;
      response.setHeader('location', '/article');
      response.end();
    } else if (path === '/to-private') {
      response.statusCode = 302;
      response.setHeader('location', 'http://10.0.0.1/secret');
      response.end();
    } else if (path === '/loop') {
      response.statusCode = 302;
      response.setHeader('location', '/loop');
      response.end();
    } else if (path === '/huge') {
      response.setHeader('content-type', 'text/plain');
      const chunk = 'x'.repeat(1024 * 1024);
      for (let i = 0; i < 6; i++) response.write(chunk);
      response.end();
    } else if (path === '/bomb') {
      response.setHeader('content-type', 'text/plain');
      response.setHeader('content-encoding', 'gzip');
      response.end(gzipSync(Buffer.alloc(20 * 1024 * 1024, 'a')));
    } else if (path === '/slow') {
      response.setHeader('content-type', 'text/plain');
      response.write('a');
      // Never ends: a slow drip.
    } else {
      response.statusCode = 404;
      response.end('no');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

// The fake web is on this machine: only the tests let 127.0.0.1 through.
const allow = { allowAddress: (address: string) => address === '127.0.0.1' };

describe('isPublicAddress', () => {
  it('refuses this server, private networks, metadata and what no site has, in every form', () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.9',
      '192.168.1.73',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '::1',
      '::',
      'fd00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '64:ff9b::a9fe:a9fe',
      '2002:c0a8:0101::1',
    ])
      expect(isPublicAddress(address), address).toBe(false);
    for (const address of ['93.184.216.34', '8.8.8.8', '2606:4700::1111', '::ffff:8.8.8.8'])
      expect(isPublicAddress(address), address).toBe(true);
  });
});

describe('readPage', () => {
  it('reads the main text of a page, without its menus, and follows a redirect on the way', async () => {
    const page = await readPage(`${base}/moved`, allow);
    expect(page.url).toBe(`${base}/article`);
    expect(page.title).toBe('Kites of Riyadh');
    expect(page.text).toContain('Every spring the families of Riyadh fly kites');
    expect(page.text).not.toContain('Sign in');
    expect(page.text).not.toContain('Privacy');
  });

  it('reads text, JSON and gzip, and refuses what it cannot read', async () => {
    expect((await readPage(`${base}/gzip`, allow)).text).toBe('Hello in gzip');
    expect((await readPage(`${base}/json`, allow)).text).toBe('{"version":"26.15.0"}');
    await expect(readPage(`${base}/pdf`, allow)).rejects.toMatchObject({ kind: 'type' });
    await expect(readPage(`${base}/nothing`, allow)).rejects.toMatchObject({ kind: 'status' });
    await expect(readPage('ftp://example.com/file', allow)).rejects.toMatchObject({ kind: 'address' });
    await expect(readPage('http://user:pass@example.com/', allow)).rejects.toMatchObject({ kind: 'address' });
  });

  it('never reads this machine or a private network, also through a name, a redirect or another form', async () => {
    for (const address of [
      `${base}/article`,
      'http://localhost/',
      'http://2130706433/',
      'http://0x7f.0.0.1/',
      'http://017700000001/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::1]/',
      'http://169.254.169.254/latest/meta-data/',
    ])
      await expect(readPage(address), address).rejects.toMatchObject({ kind: 'blocked' });
    await expect(readPage(`${base}/to-private`, allow)).rejects.toMatchObject({ kind: 'blocked' });
  });

  it('stops at too many redirects, too much on the wire or decoded, and a page that never ends', async () => {
    await expect(readPage(`${base}/loop`, allow)).rejects.toMatchObject({ kind: 'network' });
    await expect(readPage(`${base}/huge`, allow)).rejects.toMatchObject({ kind: 'too-large' });
    await expect(readPage(`${base}/bomb`, allow)).rejects.toMatchObject({ kind: 'too-large' });
    await expect(readPage(`${base}/slow`, { ...allow, timeoutMs: 500 })).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('stops at once when it is cancelled', async () => {
    const controller = new AbortController();
    const reading = readPage(`${base}/slow`, { ...allow, signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    await expect(reading).rejects.toMatchObject({ kind: 'timeout' });
  });
});

describe('readableText', () => {
  it('falls back to the body when Readability finds no article', () => {
    expect(readableText('<html><body><p>Short</p></body></html>').text).toBe('Short');
  });
});
