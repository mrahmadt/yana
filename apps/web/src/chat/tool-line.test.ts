import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { ToolLine } from './chat-view';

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

  it('uses the direction of the whole query even if its preview starts in English', () => {
    const query =
      'React Server Components كيف تعمل مكونات الخادم في التطبيقات الحديثة وما الفرق بينها وبين مكونات العميل؟';
    const html = render({ ...base, summary: 'Searched the web: React Server…', query });
    expect(html).toContain('dir="rtl">Searched the web: React Server…');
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
    expect(html).toContain(`dir="rtl">Searched the web: ${query}`);
    expect(html).not.toContain('button');
  });
});
