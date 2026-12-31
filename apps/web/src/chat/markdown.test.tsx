import i18next from 'i18next';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initReactI18next } from 'react-i18next';
import { beforeAll, describe, expect, it } from 'vitest';
import en from '../locales/en.json';
import { Markdown } from './markdown';

// The shapes that a reply's Markdown renders to, as the page serves them.
function html(text: string): string {
  return renderToStaticMarkup(createElement(Markdown, { text }));
}

beforeAll(async () => {
  await i18next.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } } });
});

describe('Markdown', () => {
  it('keeps a checklist as task-list items with their boxes', () => {
    const page = html('- [x] Photos taken\n- [ ] Interview booked');
    expect(page).toContain('task-list-item');
    expect(page).toContain('type="checkbox"');
    expect(page).toContain('checked');
  });

  it('puts a table in a scrolling frame that stays a table', () => {
    const page = html('| A | B |\n| --- | --- |\n| 1 | 2 |');
    expect(page).toContain('<section class="table-scroll"');
    expect(page).toContain('aria-label="Table"');
    expect(page).toContain('<table');
  });

  it('keeps a footnote linked to its note and back', () => {
    const page = html('Rents rose 4.9%[^1].\n\n[^1]: The senate housing report.');
    expect(page).toContain('href="#user-content-fn-1"');
    expect(page).toContain('href="#user-content-fnref-1"');
    expect(page).toContain('data-footnotes');
  });

  it('writes an outside link without the arrow in its words', () => {
    const page = html('See [the report](https://example.org/report).');
    expect(page).toContain('target="_blank"');
    expect(page).not.toContain('↗');
    expect(page).toContain('example.org');
  });

  it('folds long code and says how many lines it holds', () => {
    const lines = Array.from({ length: 30 }, (_, at) => `line ${at + 1}`).join('\n');
    const page = html(`\`\`\`text\n${lines}\n\`\`\``);
    expect(page).toContain('class="folded"');
    expect(page).toContain('Show all 30 lines');
  });

  it('leaves short code unfolded', () => {
    const page = html('```text\none\ntwo\n```');
    expect(page).not.toContain('folded');
    expect(page).not.toContain('Show all');
  });
});
