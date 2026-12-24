import type { FileVersion, FileVersions } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { FileCard, MadePicture } from './files';
import { DeleteFileBody, VersionsLine } from './versions';

beforeAll(() => startI18n(['en']));

const version = (number: number, more: Partial<FileVersion> = {}): FileVersion => ({
  version: number,
  name: 'cv.md',
  kind: 'markdown',
  size: 10,
  original: number === 1,
  changedAt: number === 1 ? null : '2026-12-24T11:10:00.000Z',
  changedBy: number === 1 ? null : 'Mira',
  restoredAt: null,
  ...more,
});
const line = (now: FileVersion, kept: FileVersion | null, shown = now.version) =>
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(VersionsLine, {
        file: { id: 'f1', name: 'cv.md', kind: 'markdown', version: shown },
        versions: { id: 'f1', now, kept } satisfies FileVersions,
        onView: () => {},
      }),
    ),
  );

describe('the versions of a file', () => {
  it('says who changed it and that the original is kept, with its buttons', () => {
    const html = line(version(3), version(1));
    for (const words of ['Changed by Mira, ', 'Your original is kept', 'View', 'Download', 'Restore'])
      expect(html).toContain(words);
    expect(html).toContain('href="/api/files/f1/content?version=1"');
    expect(line(version(3, { changedBy: null }), version(2))).toContain('Changed by an assistant, ');
    expect(line(version(3), version(2))).toContain('The version before is kept');
    expect(line(version(1), null)).toBe('');
  });

  it('says that the original was restored, and what the other version is', () => {
    const now = version(1, { restoredAt: '2026-12-24T12:00:00.000Z' });
    expect(line(now, version(2))).toContain('Your original, restored ');
    expect(line(now, version(2))).toContain('The version you undid is kept');
    const other = line(version(3), version(1), 1);
    expect(other).toContain('This is your original');
    expect(other).toContain('View the file now');
    expect(other).not.toContain('Changed by');
  });

  it('opens a PDF version in a new tab', () => {
    expect(line(version(2), version(1, { kind: 'pdf' }))).toContain(
      'href="/api/files/f1/view?version=1" target="_blank"',
    );
  });

  it('says on a card that the file changed since, and opens that version', () => {
    const card = (was?: 'earlier' | 'undone' | 'gone') =>
      renderToStaticMarkup(
        createElement(FileCard, { file: { id: 'f1', name: 'a.pdf', kind: 'pdf', version: 2, was } }),
      );
    expect(card()).not.toContain('ersion ');
    expect(card('earlier')).toContain('Earlier version<');
    expect(card('earlier')).toContain('href="/api/files/f1/view?version=2"');
    expect(card('undone')).toContain('Version you undid');
    expect(card('gone')).toContain('Earlier version, no longer kept');
    const picture = { id: 'f1', name: 'a.png', kind: 'image', version: 1, was: 'earlier' } as const;
    expect(renderToStaticMarkup(createElement(MadePicture, { file: picture }))).toContain('Earlier version');
  });

  it('says before a delete that the other version goes too', () => {
    const body = (changed: boolean) =>
      renderToStaticMarkup(createElement(DeleteFileBody, { assistantName: 'Mira', changed }));
    expect(body(true)).toContain('Its other version is deleted too.');
    expect(body(false)).not.toContain('other version');
  });
});
