import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { iconLinks, isPublicAddress, readableText, readBytes, readPage } from './page';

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
      '192.168.1.10',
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

const WORDS =
  '<p>Kabsa is rice cooked with lamb or chicken and a mix of spices, the national dish of the kingdom. '.repeat(6);
const page = (head: string, body: string) =>
  `<!doctype html><html><head><title>Riyadh food</title>${head}</head><body><nav><img src="/logo.png" alt="Logo"></nav><article><h1>Riyadh food</h1>${body}</article></body></html>`;
const PAGE_URL = 'https://food.example/guides/riyadh';

describe('the pictures of a page', () => {
  it('gives the preview picture first, then the article pictures in order, resolved against the page', () => {
    const { pictures } = readableText(
      page(
        '<meta property="og:image" content="https://cdn.example/share.jpg"><meta property="og:image:alt" content="A plate of kabsa">',
        `${WORDS}<img src="one.jpg" alt="First"><p>${WORDS}</p><img src="/two.jpg" alt=" Second\n picture ">`,
      ),
      PAGE_URL,
    );
    expect(pictures).toEqual([
      { url: 'https://cdn.example/share.jpg', alt: 'A plate of kabsa' },
      { url: 'https://food.example/guides/one.jpg', alt: 'First' },
      { url: 'https://food.example/two.jpg', alt: 'Second picture' },
    ]);
  });

  it('takes twitter:image when there is no og:image, and honours <base>', () => {
    const { pictures } = readableText(
      page(
        '<base href="https://static.example/a/"><meta name="twitter:image" content="card.png">',
        `${WORDS}<img src="b.jpg">`,
      ),
      PAGE_URL,
    );
    expect(pictures.map((picture) => picture.url)).toEqual([
      'https://static.example/a/card.png',
      'https://static.example/a/b.jpg',
    ]);
  });

  it('finds lazy pictures, also behind a placeholder', () => {
    const { pictures } = readableText(
      page(
        '',
        `${WORDS}<img src="/blank.gif" data-original="/photo/12345" alt="No extension"><img data-lazy-src="/lazy.avif"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/lazy.webp" alt="Lazy">${WORDS}<img srcset="/set-400.jpg 400w, /set-800.jpg 800w" alt="Set">`,
      ),
      PAGE_URL,
    );
    expect(pictures.map((picture) => picture.url)).toEqual([
      'https://food.example/photo/12345',
      'https://food.example/lazy.avif',
      'https://food.example/lazy.webp',
      'https://food.example/set-400.jpg',
    ]);
  });

  it('takes the copy in <noscript> of a picture that a script would load', () => {
    const { pictures } = readableText(
      page(
        '',
        `${WORDS}<img class="lazy" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="Hidden"><noscript><img src="/noscript.jpg" alt="Hidden"></noscript>`,
      ),
      PAGE_URL,
    );
    expect(pictures.map((picture) => picture.url)).toEqual(['https://food.example/noscript.jpg']);
  });

  it('takes the first preview picture that can be kept, and reads only sizes in pixels', () => {
    const { pictures } = readableText(
      page(
        '<meta property="og:image" content="data:image/png;base64,AAAA"><meta name="twitter:image" content="/card.jpg">',
        `${WORDS}<img src="/wide.jpg" width="40%"><img src="/small.jpg" height="20px">`,
      ),
      PAGE_URL,
    );
    expect(pictures.map((picture) => picture.url)).toEqual([
      'https://food.example/card.jpg',
      'https://food.example/wide.jpg',
    ]);
  });

  it('gives each preview picture its own description, or that of the same picture in the article', () => {
    const own = readableText(
      page(
        '<meta property="og:image" content="/og.jpg"><meta name="twitter:image" content="/tw.jpg"><meta name="twitter:image:alt" content="Twitter words">',
        `${WORDS}<img src="/og.jpg" alt="طبق كبسة">`,
      ),
      PAGE_URL,
    );
    expect(own.pictures).toEqual([{ url: 'https://food.example/og.jpg', alt: 'طبق كبسة' }]);
    const tiny = readableText(
      page(
        '<meta property="og:image" content="/og.jpg"><meta property="og:image:width" content="1"><meta name="twitter:image" content="/tw.jpg"><meta name="twitter:image:alt" content="Twitter words">',
        WORDS,
      ),
      PAGE_URL,
    );
    expect(tiny.pictures).toEqual([{ url: 'https://food.example/tw.jpg', alt: 'Twitter words' }]);
  });

  it('keeps an address as Markdown gives it to the page that shows it', () => {
    const { pictures, text } = readableText(
      page('', `${WORDS}<img src="/p.jpg?size[width]=800&t=crop|scale&q=%zz">`),
      PAGE_URL,
    );
    const address = 'https://food.example/p.jpg?size%5Bwidth%5D=800&t=crop%7Cscale&q=%zz';
    expect(pictures).toEqual([{ url: address, alt: '' }]);
    expect(text).toContain(`![](<${address}>)`);
  });

  it('keeps only web pictures that are real, once each, and at most four', () => {
    const long = `/${'x'.repeat(300)}.jpg`;
    const { pictures } = readableText(
      page(
        '<meta property="og:image" content="/a.jpg">',
        `${WORDS}${[
          '<img src="/a.jpg#again">',
          '<img src="/pixel.gif" width="1" height="1">',
          '<img src="/icon.png" width="32">',
          '<img src="/logo.svg">',
          '<img src="ftp://food.example/f.jpg">',
          '<img src="https://user:pass@food.example/p.jpg">',
          `<img src="${long}">`,
          '<img src="/b.jpg" width="640">',
          '<img src="/c.jpg">',
          '<img src="/d.jpg">',
          '<img src="/e.jpg">',
        ].join('')}`,
      ),
      PAGE_URL,
    );
    expect(pictures.map((picture) => picture.url)).toEqual([
      'https://food.example/a.jpg',
      'https://food.example/b.jpg',
      'https://food.example/c.jpg',
      'https://food.example/d.jpg',
    ]);
  });

  it('puts the kept pictures in the text at their place, and the preview picture at the top', () => {
    const { text } = readableText(
      page(
        '<meta property="og:image" content="https://cdn.example/share.jpg">',
        `<p>Before the plate.</p>${WORDS}<img src="/plate (1).jpg" alt="A [big] plate"><p>After the plate.</p><img src="/pixel.gif" width="1"><img src="/share.jpg#x">`,
      ),
      PAGE_URL,
    );
    expect(text.startsWith('![](<https://cdn.example/share.jpg>)\n\n')).toBe(true);
    const marker = '![A \\[big\\] plate](<https://food.example/plate%20(1).jpg>)';
    expect(text).toContain(`\n\n${marker}\n\n`);
    expect(text.indexOf('Before the plate')).toBeLessThan(text.indexOf(marker));
    expect(text.indexOf(marker)).toBeLessThan(text.indexOf('After the plate'));
    expect(text).not.toContain('pixel.gif');
    expect(text.match(/!\[/g)).toHaveLength(3);
  });

  it('has none for a page without pictures, nor for text or JSON', async () => {
    expect(readableText(page('', WORDS), PAGE_URL).pictures).toEqual([]);
    expect((await readPage(`${base}/json`, allow)).pictures).toEqual([]);
  });
});

describe('a site icon', () => {
  it('reads the links of the head, the largest first, and the manifest', () => {
    const head = `<base href="https://cdn.example.com/a/"><link rel="shortcut icon" href="16.png" sizes="16x16">
      <link rel="apple-touch-icon" href="/180.png" sizes="180x180"><link rel="icon" href="x.svg">
      <link rel="mask-icon" href="mask.svg"><link rel="icon" href="data:,"><link rel="manifest" href="site.json">`;
    expect(iconLinks(`<html><head>${head}</head><body></body></html>`, 'https://example.com/')).toEqual({
      icons: ['https://cdn.example.com/a/x.svg', 'https://cdn.example.com/180.png', 'https://cdn.example.com/a/16.png'],
      manifest: 'https://cdn.example.com/a/site.json',
    });
  });

  it('reads any file of a public address, and none of a private one', async () => {
    expect((await readBytes(`${base}/pdf`, allow)).bytes.toString()).toBe('%PDF-1.7');
    await expect(readBytes(`${base}/pdf`)).rejects.toMatchObject({ kind: 'blocked' });
    await expect(readBytes(`${base}/to-private`, allow)).rejects.toMatchObject({ kind: 'blocked' });
  });
});
