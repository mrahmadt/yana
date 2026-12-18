import type { FileView } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeAll, describe, expect, it } from 'vitest';
import { FileRow } from '../app/files-page';
import { startI18n } from '../i18n';
import { AttachChip, FileCard, FileIcon, FileThumb, thumbOf } from './files';

beforeAll(() => startI18n(['en']));

const nothing = () => {};
const NAME = 'وثيقة-التأمين.pdf';
const NEW_TAB = 'href="/api/files/f1/view" target="_blank" rel="noopener noreferrer"';
const app = (element: ReactElement) =>
  renderToStaticMarkup(
    createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, element)),
  );
const pdf = (over: Partial<FileView> = {}): FileView => ({
  id: 'f1',
  name: NAME,
  kind: 'pdf',
  size: 220_000,
  createdAt: '2026-12-18T10:00:00Z',
  folder: null,
  description: null,
  lastUsedAt: null,
  pages: 12,
  ...over,
});
const row = (over: Partial<FileView> = {}) =>
  app(
    createElement(FileRow, {
      file: pdf(over),
      onView: nothing,
      onUse: nothing,
      onDelete: nothing,
      onSave: async () => {},
      onMove: nothing,
      onRename: nothing,
    }),
  );

describe('the sign of a PDF', () => {
  it('is the thumbnail of its first page', () => {
    const html = renderToStaticMarkup(createElement(FileThumb, { file: { id: 'f1', name: NAME, kind: 'pdf' } }));
    expect(html).toContain(`<img class="file-thumb file-thumb-page" src="/api/files/f1/thumbnail" alt="${NAME}"`);
  });

  it('is the PDF icon when the server has no thumbnail', () => {
    expect(thumbOf({ id: 'f1', kind: 'pdf' }, 'f1')).toBe(false);
    expect(thumbOf({ id: 'f1', kind: 'pdf' }, 'f2')).toBe(true);
    expect(thumbOf({ id: 'f1', kind: 'text' })).toBe(false);
    expect(renderToStaticMarkup(createElement(FileIcon, { kind: 'pdf' }))).toContain('lucide-file-type');
  });
});

describe('the pages of a PDF', () => {
  it('follow its size in the row', () => {
    expect(row({ folder: 'Car' })).toMatch(/<bdi>Car<\/bdi> · 220 KB · 12 pages · [^<]*2026/);
  });

  it('say one page in the singular', () => {
    expect(row({ pages: 1 })).toMatch(/220 KB · 1 page · /);
  });

  it('are left out for other files', () => {
    expect(row({ kind: 'text', pages: null, name: 'a.txt' })).toMatch(/>220 KB · [^<]*2026</);
  });
});

describe('a PDF opens in a new tab, as itself', () => {
  it('from the card above a message', () => {
    const html = renderToStaticMarkup(createElement(FileCard, { file: { id: 'f1', name: NAME, kind: 'pdf' } }));
    expect(html).toContain(`<a class="file-card" ${NEW_TAB} aria-label="Open ${NAME} in a new tab">`);
  });

  it('from a Files row: its name and View', () => {
    const html = row();
    expect(html).toContain(`<a class="file-row-name" ${NEW_TAB}`);
    expect(html).toContain(`<a class="icon-button" ${NEW_TAB} aria-label="Open ${NAME} in a new tab"`);
    // Download stays the original.
    expect(html).toContain('href="/api/files/f1/content"');
  });

  it('from a ready chip in the message box, × staying its own button', () => {
    const html = renderToStaticMarkup(
      createElement(AttachChip, {
        name: NAME,
        kind: 'pdf',
        fileId: 'f1',
        uploading: false,
        onOpen: nothing,
        onRemove: nothing,
      }),
    );
    expect(html).toMatch(
      new RegExp(`<a class="attach-chip-open" ${NEW_TAB}[^>]*>.*?</a><button type="button" class="icon-button small"`),
    );
  });

  it('not while the chip uploads', () => {
    const html = renderToStaticMarkup(
      createElement(AttachChip, {
        name: NAME,
        kind: null,
        fileId: null,
        uploading: true,
        onOpen: nothing,
        onRemove: nothing,
      }),
    );
    expect(html).not.toContain('/view');
  });
});
