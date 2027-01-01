import { type AssistantView, type FileView, MESSAGE_IMAGES_MAX } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { FilesPage, FileTile } from '../app/files-page';
import { type Attachment, addPicked, addReady, imagesFull, readyFiles, settleUpload } from '../chat/drafts';
import { readPaste } from '../chat/paste';
import { startI18n } from '../i18n';
import { AttachChip, FileCard, FilePreview, previewText } from './files';
import { CannotSee, showsCannotSee } from './notices';

beforeAll(() => startI18n(['en']));

const nothing = () => {};
const ARABIC = 'صورة-السيارة.jpg';
const app = (element: ReactElement, client = new QueryClient()) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, element)));
const picture = (id: string): Attachment => ({
  key: `k${id}`,
  name: `${id}.jpg`,
  file: { id, name: `${id}.jpg`, kind: 'image' },
  error: null,
  image: true,
});

describe('the pickers', () => {
  it('offer every file: the server decides by the content and says why it refuses', () => {
    const client = new QueryClient();
    client.setQueryData(['assistant', 'a1'], { id: 'a1', name: 'Nora' });
    client.setQueryData(['files', 'a1'], []);
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          MemoryRouter,
          { initialEntries: ['/s/s1/a/a1/files'] },
          createElement(
            Routes,
            null,
            createElement(Route, { path: '/s/:spaceId/a/:assistantId/files', element: createElement(FilesPage) }),
          ),
        ),
      ),
    );
    expect(html).toContain('<input type="file" multiple="" hidden=""/>');
    expect(html).not.toContain('accept=');
  });
});

describe('a paste into the message box', () => {
  const now = new Date('2026-12-18T15:04:00');
  const png = new File(['x'], 'image.png', { type: 'image/png' });
  const jpeg = new File(['y'], 'image.jpg', { type: 'image/jpeg' });

  it('makes a picture alone a file of the message, named for when it was pasted', () => {
    const { images, keepFromBox } = readPaste([png], '', now);
    expect(keepFromBox).toBe(true);
    expect(images).toHaveLength(1);
    expect(images[0]?.name).toMatch(/^Pasted image .*2026.*\.png$/);
    expect(images[0]?.type).toBe('image/png');
  });

  it('leaves a text paste to the box', () => {
    expect(readPaste([], 'hello', now)).toEqual({ images: [], keepFromBox: false });
  });

  it('puts the text of a mixed paste in the box and its pictures on the message, each with its own name', () => {
    const { images, keepFromBox } = readPaste(
      [png, jpeg, new File(['z'], 'a.heic', { type: 'image/heic' })],
      'caption',
      now,
    );
    expect(keepFromBox).toBe(false);
    expect(images.map((file) => file.name.split('.').at(-1))).toEqual(['png', 'jpg']);
    expect(images[1]?.name).toMatch(/ 2\.jpg$/);
  });
});

describe('at most 8 pictures on one message', () => {
  it('refuses the pictures beyond the 8th before they upload, and still adds text files', () => {
    const seven = Array.from({ length: 7 }, (_, index) => picture(`p${index}`));
    const { added, from, imagesLeft, left } = addPicked(seven, [
      { name: 'a.jpg', image: true },
      { name: 'notes.txt', image: false },
      { name: 'b.jpg', image: true },
    ]);
    expect(added.map((item) => item.name)).toEqual(['a.jpg', 'notes.txt']);
    expect(from).toEqual([0, 1]);
    expect(imagesLeft).toBe(1);
    expect(left).toBe(0);
    expect(MESSAGE_IMAGES_MAX).toBe(8);
  });

  it('refuses a 9th picture that the browser did not name as one, once the server says it is', () => {
    const eight = Array.from({ length: 8 }, (_, index) => picture(`p${index}`));
    const { attached, added } = addPicked(eight, [{ name: 'IMG_0001', image: false }]);
    const [chip] = added;
    if (!chip) throw new Error('no chip');
    const view: FileView = {
      id: 'p9',
      name: 'IMG_0001',
      kind: 'image',
      size: 1,
      createdAt: '2026-12-18T10:00:00Z',
      folder: null,
      description: null,
      lastUsedAt: null,
    };
    const list = settleUpload(attached, chip.key, view);
    expect(list.at(-1)).toMatchObject({ file: null, error: 'At most 8 pictures on one message.' });
    expect(readyFiles(list)).toHaveLength(8);
    // A text file there is ready as before.
    const text = settleUpload(attached, chip.key, { ...view, kind: 'text' });
    expect(readyFiles(text)).toHaveLength(9);
  });

  it('frees the place of a .jpg that the server found to be text', () => {
    const seven = Array.from({ length: 7 }, (_, index) => picture(`p${index}`));
    const { attached, added } = addPicked(seven, [{ name: 'notes.jpg', image: true }]);
    const [chip] = added;
    if (!chip) throw new Error('no chip');
    // While it uploads, the browser's guess holds the 8th place.
    expect(addPicked(attached, [{ name: 'real.jpg', image: true }]).imagesLeft).toBe(1);
    const text: FileView = {
      id: 't1',
      name: 'notes.jpg',
      kind: 'text',
      size: 1,
      createdAt: '2026-12-18T10:00:00Z',
      folder: null,
      description: null,
      lastUsedAt: null,
    };
    const settled = settleUpload(attached, chip.key, text);
    expect(addPicked(settled, [{ name: 'real.jpg', image: true }]).imagesLeft).toBe(0);
    expect(imagesFull(settled, { id: 'p8', name: 'p8.jpg', kind: 'image' })).toBe(false);
  });

  it('does not count a refused picture, and refuses a 9th from Files', () => {
    const eight = Array.from({ length: 8 }, (_, index) => picture(`p${index}`));
    const ninth = { id: 'p9', name: 'p9.jpg', kind: 'image' as const };
    expect(addReady(eight, ninth)).toBe(eight);
    expect(imagesFull(eight, ninth)).toBe(true);
    const refused = [...eight.slice(0, 7), { ...picture('bad'), file: null, error: 'This is a HEIC photo.' }];
    expect(imagesFull(refused, ninth)).toBe(false);
  });
});

describe('thumbnails', () => {
  it('show on a ready picture’s chip, in place of its icon', () => {
    const html = renderToStaticMarkup(
      createElement(AttachChip, { name: ARABIC, kind: 'image', fileId: 'f1', uploading: false, onRemove: nothing }),
    );
    expect(html).toContain(`<img class="file-thumb" src="/api/files/f1/thumbnail" alt="${ARABIC}" loading="lazy"`);
    const uploading = renderToStaticMarkup(
      createElement(AttachChip, { name: ARABIC, kind: null, uploading: true, onRemove: nothing }),
    );
    expect(uploading).not.toContain('<img');
  });

  it('show on the card above a message, and a removed picture says so', () => {
    expect(
      renderToStaticMarkup(
        createElement(FileCard, { file: { id: 'f1', name: ARABIC, kind: 'image' }, onOpen: nothing }),
      ),
    ).toContain('src="/api/files/f1/thumbnail"');
    const removed = renderToStaticMarkup(createElement(FileCard, { file: { id: null, name: ARABIC, kind: 'image' } }));
    expect(removed).toContain('File removed');
    expect(removed).not.toContain('<img');
  });

  it('show on a Files tile, and not for text', () => {
    const file: FileView = {
      id: 'f1',
      name: ARABIC,
      kind: 'image',
      size: 300_000,
      createdAt: '2026-12-18T10:00:00Z',
      folder: null,
      description: null,
      lastUsedAt: null,
      width: 1568,
      height: 1176,
    };
    const row = (over: Partial<FileView>) =>
      app(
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
    expect(row({})).toMatch(
      /<span class="file-tile-picture" aria-hidden="true"><img class="file-thumb" src="\/api\/files\/f1\/thumbnail"/,
    );
    expect(row({ kind: 'text', name: 'a.txt' })).not.toContain('thumbnail');
  });
});

describe('the preview of a picture', () => {
  it('shows the resized copy and offers Download of the original', () => {
    const html = app(
      createElement(FilePreview, { file: { id: 'f1', name: ARABIC, kind: 'image' }, onClose: nothing, onUse: nothing }),
    );
    expect(html).toContain(`<img class="file-image" src="/api/files/f1/sized" alt="${ARABIC}"`);
    // Where the browser cannot share.
    expect(html).toContain('Download</button>');
    expect(html).not.toContain('Share');
    expect(html).not.toContain('Opening');
  });

  it('offers Full screen, but not for a video, which has the player’s own', () => {
    const preview = (kind: 'image' | 'video') =>
      app(createElement(FilePreview, { file: { id: 'f1', name: ARABIC, kind }, onClose: nothing }));
    // The only thing in ⋯ where the browser cannot share.
    expect(preview('image')).toContain('aria-haspopup="menu"');
    expect(preview('video')).not.toContain('aria-haspopup="menu"');
  });

  it('never asks for a picture’s text, and asks for a text file’s', () => {
    expect(previewText({ id: 'f1', name: ARABIC, kind: 'image' }).enabled).toBe(false);
    const text = previewText({ id: 'f2', name: 'a.txt', kind: 'text' });
    expect(text.enabled).toBe(true);
    expect(text.queryKey).toEqual(['file-text', 'f2', undefined]);
  });
});

describe('a model that cannot see', () => {
  const assistant = { id: 'a1', name: 'Nora' } as AssistantView;
  const ready = [picture('p1')];

  it('is said above the box when a picture is ready, with Settings when another model sees', () => {
    expect(showsCannotSee(false, ready)).toBe(true);
    const html = app(createElement(CannotSee, { assistant, elsewhere: true }));
    expect(html).toContain('Nora’s current model can’t see pictures. It stays in Files, and you can choose a model');
    expect(html).toContain('<a href="/settings/assistant/a1/model" data-discover="true">Settings</a>.');
  });

  it('leaves Settings out when no other model sees', () => {
    const html = app(createElement(CannotSee, { assistant, elsewhere: false }));
    expect(html).toContain('Nora’s current model can’t see pictures. It stays in Files.');
    expect(html).not.toContain('Settings');
  });

  it('is not said when the model sees, before it is known, or without a ready picture', () => {
    expect(showsCannotSee(true, ready)).toBe(false);
    expect(showsCannotSee(undefined, ready)).toBe(false);
    expect(showsCannotSee(false, [{ ...picture('p2'), file: null }])).toBe(false);
    expect(
      showsCannotSee(false, [{ key: 't', name: 'a.txt', file: { id: 't', name: 'a.txt', kind: 'text' }, error: null }]),
    ).toBe(false);
  });
});

// Draws a chip and keeps the elements it drew.
const capturing: { props: Parameters<typeof AttachChip>[0] | null; tree: ReactNode } = { props: null, tree: null };
function Capture() {
  capturing.tree = capturing.props && AttachChip(capturing.props);
  return capturing.tree;
}

describe('a chip in the message box', () => {
  // The chip's elements, as drawn, to find its buttons and press them.
  const drawn = (props: Parameters<typeof AttachChip>[0]) => {
    capturing.props = props;
    renderToStaticMarkup(createElement(Capture));
    const tree = capturing.tree;
    const buttons: ReactElement<{ className?: string; onClick?: () => void; children?: ReactNode }>[] = [];
    const walk = (node: ReactNode) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!isValidElement<{ children?: ReactNode; className?: string }>(node)) return;
      if (node.type === 'button') buttons.push(node as (typeof buttons)[number]);
      walk(node.props.children);
    };
    walk(tree);
    return buttons;
  };

  it('opens the preview of a ready file when tapped, and × beside it only removes it', () => {
    const onOpen = vi.fn();
    const onRemove = vi.fn();
    const props = { name: ARABIC, kind: 'image' as const, fileId: 'f1', uploading: false, onOpen, onRemove };
    const buttons = drawn(props);
    const open = buttons.find((button) => button.props.className === 'attach-chip-open');
    const remove = buttons.find((button) => button.props.className === 'icon-button small');
    open?.props.onClick?.();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onRemove).not.toHaveBeenCalled();
    remove?.props.onClick?.();
    expect(onRemove).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledOnce();
    const html = renderToStaticMarkup(createElement(AttachChip, props));
    // × is not inside the tap target.
    expect(html).toMatch(
      /<button type="button" class="attach-chip-open" aria-label="Preview [^"]+">.*?<\/button><button type="button" class="icon-button small"/,
    );
  });

  it('does not open while it uploads or after a refusal', () => {
    const onOpen = vi.fn();
    for (const props of [
      { name: 'a.jpg', kind: null, fileId: null, uploading: true, onOpen, onRemove: nothing },
      {
        name: 'a.heic',
        kind: null,
        fileId: null,
        uploading: false,
        error: 'This is a HEIC photo.',
        onOpen,
        onRemove: nothing,
      },
    ]) {
      expect(drawn(props).map((button) => button.props.className)).toEqual(['icon-button small']);
      expect(renderToStaticMarkup(createElement(AttachChip, props))).not.toContain('attach-chip-open');
    }
  });

  it('opens a preview without Use in chat, the file being on the message already', () => {
    const html = app(createElement(FilePreview, { file: { id: 'f1', name: ARABIC, kind: 'image' }, onClose: nothing }));
    expect(html).not.toContain('Use in chat');
    expect(html).toContain('Download</button>');
    const offered = app(
      createElement(FilePreview, { file: { id: 'f1', name: ARABIC, kind: 'image' }, onClose: nothing, onUse: nothing }),
    );
    expect(offered).toContain('Use in chat');
  });
});
