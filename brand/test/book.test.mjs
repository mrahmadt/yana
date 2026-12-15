import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { createRasterizer } from '../scripts/lib/raster.mjs';
import { CONTRAST_PAIRS, INTERFACE } from '../src/palette.mjs';
import { LINES } from '../src/social.mjs';

const kit = new URL('../', import.meta.url);
const html = () => readFileSync(new URL('brand-book.html', kit), 'utf8');
const SECTIONS = [
  'cover',
  'why',
  'name',
  'lines',
  'voice',
  'logo',
  'app-icons',
  'colour',
  'type',
  'assistants',
  'motion',
  'illustration',
  'applications',
  'files',
];
const COPY = [
  'first-meeting',
  'greeting',
  'working',
  'needs-you',
  'done',
  'partly-done',
  'couldnt-finish',
  'paused',
  'remembered',
  'open-work',
  'empty',
  'error',
];
const APPS = [
  'app-hero',
  'app-chat',
  'app-picker',
  'app-empty',
  'app-error',
  'app-og',
  'app-social',
  'app-readme',
  'app-docs',
  'app-slide',
];
let raster;

before(async () => {
  raster = await createRasterizer();
});
after(async () => {
  await raster?.close();
});

async function load(options) {
  const page = await raster.page('<!doctype html><title>blank</title>', options);
  const errors = [];
  const failed = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('requestfailed', (request) => failed.push(request.url()));
  await page.setContent(html(), { waitUntil: 'load' });
  return { page, errors, failed };
}

test('book is self-contained', () => {
  const book = html();
  assert.ok(!book.includes('{{'), 'a placeholder was left in the book');
  assert.doesNotMatch(book, /(src|href)=["']https?:|url\(["']?https?:/);
});

test('book renders cleanly', async () => {
  const { page, errors, failed } = await load();
  const found = await page.evaluate(
    ([sections, copy, apps]) => ({
      sections: sections.filter((id) => document.querySelector(`section#${id}`)),
      copy: copy.filter((key) => document.querySelector(`[data-copy="${key}"]`)),
      apps: apps.filter((id) => document.getElementById(id)),
    }),
    [SECTIONS, COPY, APPS],
  );
  await page.close();
  assert.deepEqual(errors, []);
  assert.deepEqual(failed, []);
  assert.deepEqual(found, { sections: SECTIONS, copy: COPY, apps: APPS });
});

test('book honours reduced motion', async () => {
  const { page } = await load({ reducedMotion: 'reduce' });
  const running = await page.evaluate(() => document.getAnimations().length);
  await page.close();
  assert.equal(running, 0);
});

test('book stays light on a dark system', async () => {
  const { page } = await load({ colorScheme: 'dark' });
  const canvas = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--color-canvas').trim(),
  );
  await page.close();
  assert.equal(canvas.toLowerCase(), INTERFACE.light.canvas.toLowerCase());
});

test('contrast table is complete', () => {
  const rows = html().match(/<tr data-pair/g) ?? [];
  assert.equal(rows.length, CONTRAST_PAIRS.length);
});

test('names read as words', async () => {
  const { page } = await load();
  const { text, pairs } = await page.evaluate(() => ({
    // biome-ignore lint/performance/useDomNodeTextContent: only rendered text counts; the inlined motion SVGs carry CSS that names the states.
    text: document.body.innerText,
    pairs: Array.from(document.querySelectorAll('tr[data-pair] td:first-child'), (td) => td.textContent),
  }));
  await page.close();
  assert.doesNotMatch(text, /couldnt/i);
  assert.deepEqual(
    pairs.filter((label) => /[a-z][A-Z]/.test(label)),
    [],
  );
});

test('voice rules', async () => {
  const { page } = await load();
  const { copy, text } = await page.evaluate(() => ({
    copy: Array.from(document.querySelectorAll('[data-copy]'), (el) => el.textContent).join('\n'),
    text: document.body.textContent,
  }));
  await page.close();
  assert.doesNotMatch(copy, /revolutioniz|supercharg|seamless|unlock|\bbots?\b|\bagents?\b|organization/i);
  for (const line of Object.values(LINES)) assert.ok(text.includes(line), `missing line: ${line}`);
});

test('planned features are labelled', async () => {
  const { page } = await load();
  const unlabelled = await page.evaluate(() => {
    const out = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (/Yana Cloud|routine|connected app/i.test(node.textContent) && !node.parentElement.closest('.planned')) {
        out.push(node.textContent.trim().slice(0, 80));
      }
    }
    return out;
  });
  await page.close();
  assert.deepEqual(unlabelled, []);
});

test('internal note stays out', () => {
  assert.doesNotMatch(html(), /unpleasant|iya na/i);
});

// Reads just enough of the PDF to list its pages in order with the content each one draws.
function pdfPages(buf) {
  const raw = buf.toString('latin1');
  const objects = new Map();
  const header = /(\d+) 0 obj\b/g;
  for (let m = header.exec(raw); m; m = header.exec(raw)) {
    const start = m.index + m[0].length;
    const streamAt = raw.indexOf('stream', start);
    const endAt = raw.indexOf('endobj', start);
    if (streamAt !== -1 && streamAt < endAt) {
      const dict = raw.slice(start, streamAt);
      let at = streamAt + 6;
      if (raw[at] === '\r') at++;
      if (raw[at] === '\n') at++;
      const length = Number(dict.match(/\/Length (\d+)/)[1]);
      objects.set(m[1], { dict, data: buf.subarray(at, at + length) });
      header.lastIndex = at + length;
    } else {
      objects.set(m[1], { dict: raw.slice(start, endAt) });
      header.lastIndex = endAt;
    }
  }
  const refs = (text) => Array.from(text.matchAll(/(\d+) 0 R/g), (r) => r[1]);
  const walk = (id) => {
    const { dict } = objects.get(id);
    if (/\/Type\s*\/Pages\b/.test(dict)) return refs(dict.match(/\/Kids\s*\[([^\]]*)\]/)[1]).flatMap(walk);
    const contents = refs(dict.match(/\/Contents\s*(\[[^\]]*\]|\d+ 0 R)/)[1]).map((ref) => objects.get(ref));
    return [
      contents.map((o) => (/FlateDecode/.test(o.dict) ? inflateSync(o.data) : o.data).toString('latin1')).join('\n'),
    ];
  };
  const root = [...objects.entries()].find(([, o]) => /\/Type\s*\/Pages\b/.test(o.dict) && !/\/Parent/.test(o.dict));
  return walk(root[0]);
}

test('every pdf page carries text', () => {
  const pages = pdfPages(readFileSync(new URL('brand-book.pdf', kit)));
  const blank = pages.flatMap((content, i) => (/\bT[Jj]\b/.test(content) ? [] : [i + 1]));
  assert.deepEqual(blank, [], `blank pages: ${blank}`);
});

test('pdf exports', () => {
  const pdf = readFileSync(new URL('brand-book.pdf', kit));
  assert.equal(pdf.toString('latin1', 0, 4), '%PDF');
  const pages = pdf.toString('latin1').match(/\/Type\s*\/Page(?!s)/g) ?? [];
  assert.ok(pages.length >= 14, `only ${pages.length} pages`);
});

test('ready and done play again when a reader reaches them', async () => {
  const { page } = await load();
  const states = await page.evaluate(async () => {
    const avatar = document.querySelector('section#motion [data-state="ready"]').closest('.av');
    for (const animation of avatar.getAnimations({ subtree: true })) animation.finish();
    avatar.scrollIntoView({ block: 'center' });
    await new Promise((resolve) => setTimeout(resolve, 400));
    return avatar.getAnimations({ subtree: true }).map((animation) => animation.playState);
  });
  await page.close();
  assert.ok(states.length > 0, 'ready has no animation');
  assert.ok(
    states.every((state) => state === 'running'),
    `ready is ${states.join(', ')}`,
  );
});
