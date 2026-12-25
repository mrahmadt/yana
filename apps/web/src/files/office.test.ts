import type { FileKind, FileText } from '@app/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { FileBody, FileCard, previewText } from './files';

beforeAll(() => startI18n(['en']));

const body = (kind: FileKind, text = '[Sheet: ميزانية]\nمدرسة\t1200') =>
  renderToStaticMarkup(
    createElement(FileBody, { file: { id: 'f1', name: 'budget', kind, text, truncated: false } satisfies FileText }),
  );
const LINE =
  'This is the text that Yana reads from this file. Download it to see it as it looks. Page headers, comments and text inside pictures are not in it.';

describe('a file that Yana does not read', () => {
  it('has an icon of its own, and its text is not asked for', () => {
    const file = { id: 'f1', name: 'photos.zip', kind: 'other' as const };
    const html = renderToStaticMarkup(createElement(FileCard, { file }));
    expect(html).toContain('lucide-file ');
    expect(html).toContain('aria-label="Preview photos.zip"');
    expect(previewText(file).enabled).toBe(false);
  });
});

describe('an Office file', () => {
  it.each([
    ['word', 'lucide-file-text'],
    ['excel', 'lucide-sheet'],
    ['powerpoint', 'lucide-presentation'],
  ] as const)('%s: a card with its icon, which opens the preview', (kind, icon) => {
    const html = renderToStaticMarkup(createElement(FileCard, { file: { id: 'f1', name: 'budget', kind } }));
    expect(html).toContain(icon);
    expect(html).toContain('aria-label="Preview budget"');
  });

  it.each(['word', 'excel', 'powerpoint'] as const)('%s: its text, under a line that says what it is', (kind) => {
    const html = body(kind);
    expect(html.indexOf(LINE)).toBeGreaterThan(-1);
    expect(html.indexOf(LINE)).toBeLessThan(html.indexOf('مدرسة'));
    expect(html).toContain('<pre class="file-text" dir="auto">');
  });

  it('a text file has no such line', () => {
    expect(body('text')).not.toContain('This is the text that Yana reads');
  });
});
