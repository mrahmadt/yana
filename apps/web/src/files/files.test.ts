import type { FileView } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { DescribeForm, DescriptionEditor, FileTile } from '../app/files-page';
import { startI18n } from '../i18n';
import { AttachChip, FileBody, FileCard } from './files';

beforeAll(() => startI18n(['en']));

const ARABIC = 'خطة-رمضان.md';
const nothing = () => {};
const saved = async () => {};
const withQueries = (element: ReactElement) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, element));

describe('FileCard', () => {
  it('shows the name, which opens the preview', () => {
    const html = renderToStaticMarkup(
      createElement(FileCard, { file: { id: 'f1', name: 'car-policy.txt', kind: 'text' }, onOpen: nothing }),
    );
    expect(html).toContain('<button type="button" class="file-card" aria-label="Preview car-policy.txt"');
    expect(html).toContain('<bdi class="file-name">car-policy.txt</bdi>');
    expect(html).not.toContain('KB');
  });

  it('keeps an Arabic name in its own direction', () => {
    const html = renderToStaticMarkup(createElement(FileCard, { file: { id: 'f1', name: ARABIC, kind: 'markdown' } }));
    expect(html).toContain(`aria-label="Preview ${ARABIC}"`);
    expect(html).toContain(`<bdi class="file-name">${ARABIC}</bdi>`);
  });

  it('shows a deleted file as its name and File removed, not as a button', () => {
    const html = renderToStaticMarkup(createElement(FileCard, { file: { id: null, name: ARABIC, kind: 'text' } }));
    expect(html).toContain('class="file-card removed"');
    expect(html).toContain(`<bdi>${ARABIC}</bdi> · File removed`);
    expect(html).not.toContain('<button');
  });
});

describe('AttachChip', () => {
  it('shows the name and a × that names it', () => {
    const html = renderToStaticMarkup(
      createElement(AttachChip, { name: ARABIC, kind: 'markdown', uploading: false, onRemove: nothing }),
    );
    expect(html).toContain(`<bdi class="file-name">${ARABIC}</bdi>`);
    expect(html).toContain(`aria-label="Remove ${ARABIC}"`);
    expect(html).not.toContain('Uploading');
  });

  it('says that it is uploading', () => {
    const html = renderToStaticMarkup(
      createElement(AttachChip, { name: 'car-policy.txt', kind: null, uploading: true, onRemove: nothing }),
    );
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('Uploading…');
  });
});

describe('FileTile', () => {
  const file: FileView = {
    id: 'f1',
    name: ARABIC,
    kind: 'csv',
    size: 3200,
    createdAt: '2026-12-17T10:00:00Z',
    folder: null,
    description: null,
    lastUsedAt: null,
  };
  const row = (over: Partial<FileView> = {}) =>
    withQueries(
      createElement(FileTile, {
        file: { ...file, ...over },
        onView: nothing,
        onUse: nothing,
        onDelete: nothing,
        onDescribe: nothing,
        onMove: nothing,
        onRename: nothing,
      }),
    );

  it('shows the name as the main target, the size and the date, and no kind', () => {
    const html = row();
    expect(html).toContain(
      `<button type="button" class="file-tile-name" title="${ARABIC}"><bdi>${ARABIC}</bdi></button>`,
    );
    expect(html).toMatch(/>3\.2 KB · [^<]+/);
    expect(html).not.toContain('CSV ·');
  });

  it('has one ⋯ menu for what can be done with it, named with the file', () => {
    const html = row();
    expect(html).toContain(`aria-label="More actions for ${ARABIC}"`);
    expect(html.match(/<button/g)).toHaveLength(2);
  });

  it('shows the same in English', () => {
    const english = row({ name: 'car-policy.txt', kind: 'text', size: 12_000 });
    expect(english).toMatch(/>12 KB · [^<]+/);
    expect(english).not.toContain('Text ·');
    expect(english).toContain('<span class="file-tile-ending">txt</span>');
  });

  it('has no description when there is none', () => {
    expect(row()).not.toContain('file-tile-description');
  });

  it('shows the description in its own direction, and in its details when the file was last used', () => {
    const description = 'خطة الشهر: الإفطار مع العائلة كل جمعة، والتبرع في العشر الأواخر.';
    const html = row({ description, lastUsedAt: '2026-12-18T08:00:00Z' });
    expect(html).toContain(`<p class="file-tile-description" dir="auto">${description}</p>`);
    expect(html).not.toContain('last used');
    const details = renderToStaticMarkup(
      createElement(DescribeForm, {
        file: { ...file, description, lastUsedAt: '2026-12-18T08:00:00Z' },
        onClose: nothing,
        onSave: saved,
      }),
    );
    expect(details).toMatch(/>3\.2 KB · [^<]*2026 · last used [^<]*2026/);
    expect(details).toContain(`${description}</textarea>`);
  });
});

describe('DescriptionEditor', () => {
  const render = (over: Partial<Parameters<typeof DescriptionEditor>[0]> = {}) =>
    renderToStaticMarkup(
      createElement(DescriptionEditor, {
        name: 'car-policy.txt',
        text: 'Car insurance, valid to March 2027',
        error: null,
        busy: false,
        onChange: nothing,
        onSave: nothing,
        onCancel: nothing,
        ...over,
      }),
    );

  it('shows the text with its count, Save and Cancel', () => {
    const html = render();
    expect(html).toContain('>Description</label>');
    expect(html).toContain('34 of 300 characters');
    expect(html).toContain('Car insurance, valid to March 2027</textarea>');
    expect(html).toContain('>Save</button>');
    expect(html).toContain('>Cancel</button>');
  });

  it('keeps what was typed beside the reason a save failed', () => {
    const html = render({ text: 'x'.repeat(320), error: 'At most 300 characters' });
    expect(html).toContain(`${'x'.repeat(320)}</textarea>`);
    expect(html).toContain('class="field-error">At most 300 characters</p>');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toMatch(/<button type="submit"[^>]*disabled/);
  });

  it('shows that it is saving', () => {
    const html = render({ busy: true });
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('readOnly');
  });
});

describe('FileBody', () => {
  const render = (file: Parameters<typeof FileBody>[0]['file']) =>
    renderToStaticMarkup(createElement(FileBody, { file }));

  it('shows plain text in its own direction and code left to right', () => {
    expect(render({ id: 'f', name: 'a.txt', kind: 'text', text: 'مرحبا', truncated: false })).toContain(
      '<pre class="file-text" dir="auto">مرحبا</pre>',
    );
    expect(render({ id: 'f', name: 'a.py', kind: 'code', text: 'x = 1', truncated: false })).toContain(
      '<pre class="file-text" dir="ltr">x = 1</pre>',
    );
  });

  it('shows an HTML file as its page, in a closed frame where its scripts run and nothing loads', () => {
    const html = render({ id: 'f', name: 'report.html', kind: 'code', text: '<h1>Report</h1>', truncated: false });
    expect(html).toContain(
      '<iframe class="file-page" title="report.html" allow="clipboard-write *" sandbox="allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox"',
    );
    // With this one, the page's scripts would reach Yana as the person.
    expect(html).not.toContain('allow-same-origin');
    expect(html).toContain('default-src &#x27;none&#x27;');
    expect(html).toContain('&lt;h1&gt;Report&lt;/h1&gt;');
    // A link to a place in the page stays in its frame.
    expect(render({ id: 'f', name: 'r.html', kind: 'code', text: '<a href="#s">x</a>', truncated: false })).toContain(
      '&lt;a target=_self href=&quot;#s&quot;&gt;',
    );
    // A long one that came cut is shown as its source.
    expect(render({ id: 'f', name: 'report.html', kind: 'code', text: '<h1>', truncated: true })).toContain('<pre');
  });

  it('formats Markdown', () => {
    expect(render({ id: 'f', name: 'a.md', kind: 'markdown', text: '# Plan\n\n**now**', truncated: false })).toContain(
      '<strong>now</strong>',
    );
  });

  it('shows CSV as a table, at most 200 rows, and says when it shows only the start', () => {
    const text = ['Date,km', ...Array.from({ length: 300 }, (_, index) => `d${index},${index}`)].join('\n');
    const html = render({ id: 'f', name: 'log.csv', kind: 'csv', text, truncated: true });
    expect(html).toContain('<th dir="auto">Date</th>');
    expect(html).toContain('Showing 200 of 300 rows');
    expect(html.match(/<tr>/g)).toHaveLength(201);
    expect(html).toContain('This preview shows the start of the file.');
  });
});
