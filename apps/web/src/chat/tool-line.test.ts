import type { ToolCall } from '@app/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { pictureGalleries, ToolLine } from './chat-view';

beforeAll(() => startI18n(['en']));

const render = (call: Parameters<typeof ToolLine>[0]['call']) =>
  renderToStaticMarkup(createElement(ToolLine, { call }));
const base = { id: 'c1', name: 'web_search', offset: 0, status: 'done' as const };

describe('ToolLine', () => {
  it('opens to the whole query of a long search, also when it found nothing', () => {
    const query = `${'travel insurance for a family of four '.repeat(4)}HL-229177`;
    const html = render({ ...base, summary: `Searched the web: ${query.slice(0, 79)}…`, query });
    expect(html).toContain('Full search');
    expect(html).toContain(query);
  });

  it('shows each provider search in order and gives mixed text its own direction', () => {
    const queries = ['React أفضل طريقة لكتابة المكونات', 'Version history'];
    const html = render({ ...base, summary: 'Searched the web: React أفضل طريقة لكتابة المكونات', queries });
    expect(html).toContain('2 searches');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/dir="rtl">React أفضل طريقة لكتابة المكونات<\/p>.*dir="ltr">Version history<\/p>/);
  });

  it('starts the line with the app’s words, and gives the whole query its own direction', () => {
    const query =
      'React Server Components كيف تعمل مكونات الخادم في التطبيقات الحديثة وما الفرق بينها وبين مكونات العميل؟';
    const html = render({ ...base, summary: 'Searched the web: React Server…', query });
    expect(html).toContain('dir="auto">Searched the web: React Server…');
    expect(html).toContain(`dir="rtl">${query}</p>`);
  });

  it('shows the whole query above the results', () => {
    const html = render({
      ...base,
      summary: 'Searched the web: travel…',
      query: 'travel insurance',
      links: [{ title: 'Offers', url: 'https://example.com/offers' }],
    });
    expect(html).toContain('1 result');
    expect(html.indexOf('travel insurance')).toBeLessThan(html.indexOf('example.com/offers'));
  });

  it('has nothing to open for a short search that found nothing', () => {
    expect(render({ ...base, summary: 'Searched the web: weather' })).not.toContain('button');
    const query = 'React Native شرح بالعربي';
    const html = render({ ...base, summary: `Searched the web: ${query}`, query });
    expect(html).toContain(`dir="auto">Searched the web: ${query}`);
    expect(html).not.toContain('button');
  });
});

describe('the pictures of a page read', () => {
  const pictures = [
    { url: 'https://cdn.example/share.jpg', alt: 'كبسة على طبق' },
    { url: 'https://food.example/two.jpg', alt: '' },
    { url: 'https://food.example/three.jpg', alt: 'Third' },
  ];
  const read = {
    ...base,
    name: 'web_fetch',
    summary: 'Read food.example',
    links: [{ title: 'Riyadh food', url: 'https://food.example/riyadh', pictures }],
  };
  const images = (html: string) => html.match(/<img [^>]*>/g) ?? [];

  it('shows the first picture large, its description and site, and the rest on request', () => {
    const html = render(read);
    const [first, ...others] = images(html);
    expect(others).toEqual([]);
    expect(first).toContain('src="https://cdn.example/share.jpg"');
    expect(first).toContain('loading="lazy"');
    expect(first).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain('<bdi>كبسة على طبق</bdi> · <bdi>cdn.example</bdi>');
    expect(html).toContain('Show 2 more');
  });

  it('starts folded when the reply read several pages', () => {
    const html = renderToStaticMarkup(createElement(ToolLine, { call: read, pictures: 'folded' }));
    expect(images(html)).toEqual([]);
    expect(html).toContain('Show 3 pictures');
  });

  it('shows none for a page read that failed, a page without pictures, or another read of the page', () => {
    expect(images(render({ ...read, status: 'failed' }))).toEqual([]);
    expect(renderToStaticMarkup(createElement(ToolLine, { call: read, pictures: 'none' }))).not.toContain('picture');
    expect(images(render({ ...read, links: [{ title: 'Riyadh food', url: 'https://food.example/riyadh' }] }))).toEqual(
      [],
    );
  });

  it('shows each page once, opens one page when the reply ends, and folds while it is written or read several', () => {
    const other = {
      ...base,
      id: 'c2',
      name: 'web_fetch',
      summary: 'Read news.example',
      links: [{ title: 'News', url: 'https://news.example/a' }],
    };
    const again = { ...read, id: 'c3' };
    const reply = (status: 'streaming' | 'complete', tools: ToolCall[]) =>
      pictureGalleries({ status, tools } as unknown as Parameters<typeof pictureGalleries>[0]);
    expect(reply('complete', [read, again])).toEqual({ shownWith: new Set(['c1']), folded: false });
    expect(reply('streaming', [read]).folded).toBe(true);
    // Two pages, also when only one has pictures.
    expect(reply('complete', [read, other])).toEqual({ shownWith: new Set(['c1']), folded: true });
  });
});
