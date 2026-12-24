import type { AssistantView, FileNotice, FileView } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import {
  FileTile,
  FolderChips,
  folderNameFits,
  foldersOf,
  inFolder,
  MoveForm,
  RenameDialog,
  RenameForm,
} from '../app/files-page';
import { startI18n } from '../i18n';
import { AttachChip, MessageFiles } from './files';
import { deleteFromCard, FileNoticeCard, FileNotices, noticeAction, UnusedFiles } from './notices';

beforeAll(() => startI18n(['en']));

const nothing = () => {};
const later = async () => {};
const file = (over: Partial<FileView>): FileView => ({
  id: 'f1',
  name: 'car-policy.txt',
  kind: 'text',
  size: 22_000,
  createdAt: '2026-12-18T10:00:00Z',
  folder: null,
  description: null,
  lastUsedAt: null,
  ...over,
});
const files = [
  file({ id: 'f1', folder: 'Car' }),
  file({ id: 'f2', name: 'خطة-رمضان.md', kind: 'markdown', folder: 'البيت' }),
  file({ id: 'f3', name: 'service-log.csv', kind: 'csv', folder: 'Car' }),
  file({ id: 'f4', name: 'notes.txt' }),
];
const withApp = (element: ReactElement, client = new QueryClient()) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, element)));

describe('folder chips', () => {
  it('lists each folder once with its count, from the list', () => {
    expect(foldersOf(files)).toEqual([
      { name: 'Car', count: 2 },
      { name: 'البيت', count: 1 },
    ]);
  });

  it('filter the list without changing it', () => {
    expect(inFolder(files, null)).toBe(files);
    expect(inFolder(files, 'Car').map((item) => item.id)).toEqual(['f1', 'f3']);
  });

  it('show All and each folder, with the chosen one pressed and marked', () => {
    const html = renderToStaticMarkup(
      createElement(FolderChips, { folders: foldersOf(files), total: 4, chosen: 'البيت', onChoose: nothing }),
    );
    expect(html).toContain('<legend class="visually-hidden">Folders</legend>');
    expect(html).toMatch(
      /aria-pressed="false" title="All">.*?<bdi class="filter-chip-name">All<\/bdi><span class="filter-chip-count" aria-hidden="true">4<\/span>.*?4 files/,
    );
    expect(html).toMatch(
      /class="filter-chip on" aria-pressed="true" title="البيت">.*?lucide-folder.*?<bdi class="filter-chip-name">البيت<\/bdi>.*?1 file</,
    );
  });

  it('keep a long folder name whole in the title and the accessible name, however it is cut on screen', () => {
    const long = 'Very_long_folder_name_without_spaces_40';
    const html = renderToStaticMarkup(
      createElement(FolderChips, { folders: [{ name: long, count: 1 }], total: 1, chosen: null, onChoose: nothing }),
    );
    expect(html).toContain(`title="${long}"`);
    expect(html).toContain(`<bdi class="filter-chip-name">${long}</bdi>`);
  });
});

describe('a row in a folder', () => {
  const row = (over: Partial<FileView>) =>
    withApp(
      createElement(FileTile, {
        file: file(over),
        onView: nothing,
        onUse: nothing,
        onDelete: nothing,
        onDescribe: nothing,
        onMove: nothing,
        onRename: nothing,
      }),
    );

  it('shows the folder before the size, without kind, "added" or last used', () => {
    const html = row({ folder: 'البيت', lastUsedAt: '2026-12-18T12:00:00Z' });
    expect(html).toMatch(/<bdi>البيت<\/bdi> · 22 KB · [^<]+</);
    expect(html).not.toContain('added');
  });
});

describe('Move to folder', () => {
  const LONG = 'Ahmad_AlTwaijiry_Microsoft_Profile_and_the_rest_of_a_very_long_name_without_spaces.md';
  const folders = [
    { name: 'Car', count: 2 },
    { name: 'البيت', count: 1 },
    { name: 'Travel_and_holidays_2027_with_the_family', count: 3 },
  ];
  const render = (initial?: Parameters<typeof MoveForm>[0]['initial'], over: Partial<FileView> = {}) =>
    renderToStaticMarkup(
      createElement(MoveForm, { file: file({ name: LONG, folder: 'Car', ...over }), folders, onMove: later, initial }),
    );

  it('names the file under the title, then a row for No folder and each folder with its count', () => {
    const html = render();
    expect(html).toContain(`<p class="supporting dialog-subject"><bdi>${LONG}</bdi></p>`);
    const rows = [...html.matchAll(/<bdi class="file-name">([^<]*)<\/bdi>/g)].map((match) => match[1]);
    expect(rows).toEqual(['No folder', 'Car', 'البيت', 'Travel_and_holidays_2027_with_the_family']);
    expect(html).toContain('lucide-folder-minus');
    expect(html).toContain('3 files');
    expect(html).not.toContain('type="radio"');
  });

  it('marks the current folder with a check, and No folder when the file has none', () => {
    const html = render();
    expect(html).toMatch(
      /class="folder-option current" aria-current="true">.*?<bdi class="file-name">Car<\/bdi>.*?lucide-check.*?Current folder/,
    );
    expect(html.match(/aria-current/g)).toHaveLength(1);
    expect(render(undefined, { folder: null })).toMatch(
      /class="folder-option current" aria-current="true">.*?<bdi class="file-name">No folder<\/bdi>/,
    );
  });

  it('shows the move on its way on its row, with the other rows held', () => {
    const html = render({ busy: 'البيت' });
    expect(html).toMatch(/aria-busy="true">.*?<bdi class="file-name">البيت<\/bdi>.*?lucide-loader/);
    expect(html.match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it('keeps the dialog with the server’s words when a move is refused', () => {
    const html = render({ error: 'The file could not be moved.' });
    expect(html).toContain('<p class="field-error" role="alert">The file could not be moved.</p>');
  });

  it('creates a folder and moves the file only with a name that fits', () => {
    expect(render()).toMatch(/<button type="submit"[^>]*disabled[^>]*>Create and move/);
    expect(render({ name: 'مستندات' })).toMatch(/<button type="submit" class="button primary "[^>]*>Create and move/);
    expect(render({ name: 'مستندات' })).not.toMatch(/<button type="submit"[^>]*disabled/);
    expect(render({ name: 'a/b' })).toMatch(/<button type="submit"[^>]*disabled/);
    expect(folderNameFits('x'.repeat(41))).toBe(false);
    expect(folderNameFits('  Car  ')).toBe(true);
    expect(folderNameFits('a\nb')).toBe(false);
    expect(render()).toContain('At most 40 characters, without /');
  });
});

describe('Rename', () => {
  const LONG = 'Ahmad_AlTwaijiry_Microsoft_Profile_2026_with_every_detail.md';
  it('is titled Rename file, with the file’s name under the title', () => {
    const html = renderToStaticMarkup(
      createElement(RenameDialog, { file: file({ name: LONG }), onClose: nothing, onRename: later }),
    );
    expect(html).toMatch(/<h2 id="[^"]*">Rename file<\/h2>/);
    expect(html).toContain(`<p class="supporting dialog-subject"><bdi>${LONG}</bdi></p>`);
    expect(html).not.toContain(`Rename ${LONG}`);
  });

  it('starts from the name, and keeps what was typed beside a refusal', () => {
    const start = renderToStaticMarkup(
      createElement(RenameForm, { file: file({}), onClose: nothing, onRename: later }),
    );
    expect(start).toContain('value="car-policy.txt"');
    expect(start).toMatch(/<button type="submit"[^>]*disabled/);
    const refused = renderToStaticMarkup(
      createElement(RenameForm, {
        file: file({}),
        onClose: nothing,
        onRename: later,
        initial: { name: 'تأمين السيارة.txt', error: 'At most 255 characters' },
      }),
    );
    expect(refused).toContain('value="تأمين السيارة.txt"');
    expect(refused).toContain('At most 255 characters');
  });
});

describe('several files on a message', () => {
  it('shows a refused upload on its own chip, with ×', () => {
    const html = renderToStaticMarkup(
      createElement(AttachChip, {
        name: 'scan.jpg',
        kind: null,
        uploading: false,
        error: 'Only text files can be attached for now.',
        onRemove: nothing,
      }),
    );
    expect(html).toContain('class="attach-chip failed"');
    expect(html).toContain('role="alert">Only text files can be attached for now.</span>');
    expect(html).toContain('aria-label="Remove scan.jpg"');
  });

  it('shows the cards in order, a removed one among them', () => {
    const html = renderToStaticMarkup(
      createElement(MessageFiles, {
        files: [
          { id: 'f1', name: 'a.txt', kind: 'text' },
          { id: null, name: 'خطة.md', kind: 'markdown' },
          { id: 'f3', name: 'c.csv', kind: 'csv' },
        ],
      }),
    );
    expect(html).toMatch(/class="message-files">.*a\.txt.*<bdi>خطة\.md<\/bdi> · File removed.*c\.csv/);
  });
});

describe('notices of Files', () => {
  const storage: FileNotice = { id: 'n1', kind: 'storage', createdAt: '2026-12-18T10:00:00Z' };
  const unused: FileNotice = {
    id: 'n2',
    kind: 'unused',
    createdAt: '2026-12-18T10:00:00Z',
    files: [
      file({ id: 'f2', name: 'خطة-رمضان.md', lastUsedAt: '2026-08-01T10:00:00Z' }),
      file({ id: 'f9', name: 'old.txt' }),
    ],
  };
  const card = (notice: FileNotice, busy: string | null = null) =>
    renderToStaticMarkup(
      createElement(FileNoticeCard, {
        notice,
        name: 'Nora',
        busy,
        error: null,
        onReview: nothing,
        onClose: nothing,
        onKeep: nothing,
        onDelete: nothing,
      }),
    );

  it('says that the files reached 100 MB, with Review files and Not now', () => {
    const html = card(storage);
    expect(html).toContain('Nora’s files reached 100 MB');
    expect(html).toContain('>Review files</button>');
    expect(html).toContain('>Not now</button>');
  });

  it('asks about the unused files in one short card', () => {
    const html = card(unused);
    expect(html).toContain('Keep these 2 files?');
    expect(html).toContain('<span><bdi>Nora</bdi> hasn’t used them for 3 months</span> · ');
    expect(html).toContain('<bdi>خطة-رمضان.md</bdi>, <bdi>old.txt</bdi>');
    expect(html).toContain('>Look at them</button>');
    expect(html).toContain('>Not now</button>');
    expect(html).not.toContain('Keep old.txt');
  });

  it('names three files and counts the rest', () => {
    const many = { ...unused, files: ['1', '2', '3', '4', '5'].map((n) => file({ id: n, name: `${n}.txt` })) };
    expect(card(many)).toContain('<bdi>3.txt</bdi></span> and 2 more');
  });

  it('lists each unused file in the window with Keep and Delete, and what each does', () => {
    const html = renderToStaticMarkup(
      createElement(UnusedFiles, {
        files: unused.kind === 'unused' ? unused.files : [],
        name: 'Nora',
        group: false,
        busy: 'f2',
        onKeep: nothing,
        onDelete: nothing,
      }),
    );
    expect(html).toContain('<bdi class="file-name">خطة-رمضان.md</bdi>');
    expect(html).toMatch(/22 KB · last used [^<]*2026/);
    expect(html).toContain('aria-label="Keep old.txt"');
    expect(html).toContain('aria-label="Delete old.txt"');
    expect(html).toContain('Nora does not ask again about a file you keep. A file is deleted only after you confirm.');
    // The file whose action is on its way shows so.
    expect(html).toMatch(/aria-label="Keep خطة-رمضان.md" class="button {2}" disabled="" aria-busy="true"/);
  });

  it('shows the notices the server has, also before the chat has a message', () => {
    const client = new QueryClient();
    client.setQueryData(['notices', 'a1'], [storage, unused]);
    const assistant = { id: 'a1', spaceId: 's1', name: 'Nora' } as AssistantView;
    const html = withApp(createElement(FileNotices, { assistant }), client);
    expect(html).toContain('class="chat-notices"');
    expect(html).toContain('reached 100 MB');
    expect(html).toContain('3 months');
  });

  it('shows nothing when there is no notice', () => {
    const client = new QueryClient();
    client.setQueryData(['notices', 'a1'], []);
    const assistant = { id: 'a1', spaceId: 's1', name: 'Nora' } as AssistantView;
    expect(withApp(createElement(FileNotices, { assistant }), client)).toBe('');
  });
});

describe('deleting from the card of unused files', () => {
  it('asks the card’s own route, then reads the chat and Files again', async () => {
    const request = vi.fn(async () => undefined);
    const afterDelete = vi.fn(async () => {});
    await deleteFromCard('n2', 'f7', afterDelete, request as never);
    expect(request).toHaveBeenCalledWith('POST', '/api/notices/n2/files/f7/delete');
    expect(afterDelete).toHaveBeenCalledOnce();
  });

  it('shows the server’s words and reads the notices again when the file left the card (409)', async () => {
    const words = 'Nora used this file since, so it is no longer on the card.';
    const request = vi.fn(async () => {
      throw new ApiError(words, 409);
    });
    const afterDelete = vi.fn(async () => {});
    const reload = vi.fn(async () => {});
    const error = await noticeAction(() => deleteFromCard('n2', 'f7', afterDelete, request as never), reload);
    expect(error).toBe(words);
    expect(afterDelete).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reads the notices again after an action that worked, with no error', async () => {
    const reload = vi.fn(async () => {});
    expect(await noticeAction(async () => {}, reload)).toBeNull();
    expect(reload).toHaveBeenCalledOnce();
  });
});
