import type { AssistantDetail, ChatEvent, FileView } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DescribeFiles, saveDescribeFiles } from '../app/assistant-settings';
import { DescribingLine, FileRow, filesChanged } from '../app/files-page';
import { startI18n } from '../i18n';
import { uploadFile } from './files';

beforeAll(() => startI18n(['en']));
afterEach(() => vi.unstubAllGlobals());
// The setup link's token lives in the tab's storage; there is none here.
const storage = () => vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: nothing, removeItem: nothing });

const nothing = () => {};
const app = (element: ReactElement) =>
  renderToStaticMarkup(
    createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, element)),
  );
const file = (over: Partial<FileView>): FileView => ({
  id: 'f1',
  name: 'car-policy.txt',
  kind: 'text',
  size: 12_000,
  createdAt: '2026-12-18T10:00:00Z',
  folder: null,
  description: 'Car insurance, valid to March 2027.',
  descriptionBy: 'person',
  lastUsedAt: null,
  ...over,
});
const row = (over: Partial<FileView>) =>
  app(
    createElement(FileRow, {
      file: file(over),
      onView: nothing,
      onUse: nothing,
      onDelete: nothing,
      onSave: async () => {},
      onMove: nothing,
      onRename: nothing,
      assistantName: 'Nora',
    }),
  );

describe('a description written by the assistant', () => {
  it('says who wrote it after the text', () => {
    const description = 'وثيقة تأمين السيارة حتى مارس ٢٠٢٧.';
    const html = row({ description, descriptionBy: 'assistant' });
    expect(html).toContain(
      `<span class="file-description-text" dir="auto">${description}</span><span class="file-description-by">Written by Nora</span>`,
    );
  });

  it('has no label when the person wrote it', () => {
    expect(row({ descriptionBy: 'person' })).not.toContain('Written by');
    expect(row({ descriptionBy: undefined })).not.toContain('Written by');
  });
});

describe('Describe new files, in the assistant’s settings', () => {
  const assistant = { id: 'a1', name: 'Nora', spaceId: 's1', describeFiles: true } as AssistantDetail;

  it('is a switch with its line, on by default', () => {
    const html = app(createElement(DescribeFiles, { assistant }));
    expect(html).toContain('<h2>Files</h2>');
    expect(html).toMatch(/<span class="label">Describe new files<\/span>/);
    expect(html).toContain(
      'Nora writes a short description of each new file with its AI model, so you can find it later.',
    );
    expect(html).toMatch(/<input type="checkbox" role="switch" class="switch" aria-checked="true"[^>]*checked=""/);
    expect(app(createElement(DescribeFiles, { assistant: { ...assistant, describeFiles: undefined } }))).toContain(
      'aria-checked="true"',
    );
    expect(app(createElement(DescribeFiles, { assistant: { ...assistant, describeFiles: false } }))).toContain(
      'aria-checked="false"',
    );
  });

  it('saves the change at once', async () => {
    const request = vi.fn(async () => undefined);
    await saveDescribeFiles('a1', false, request as never);
    expect(request).toHaveBeenCalledWith('PATCH', '/api/assistants/a1', { describeFiles: false });
  });
});

describe('the line on the Files page', () => {
  it('names the model that it sends to, with a link to the settings', () => {
    const html = app(createElement(DescribingLine, { assistantId: 'a1', name: 'Nora', model: 'GPT-5.5 mini' }));
    expect(html).toContain('by sending parts of it (or the picture) to GPT-5.5 mini. Turn it off in Nora’s');
    expect(html).toContain('<a href="/settings/assistant/a1/profile" data-discover="true">settings</a>');
  });

  it('leaves the model out when there is none', () => {
    const html = app(createElement(DescribingLine, { assistantId: 'a1', name: 'Nora', model: null }));
    expect(html).toContain('by sending parts of it (or the picture). Turn it off');
    expect(html).not.toContain(' to ');
  });
});

describe('uploads', () => {
  const answer = () => vi.fn(async () => new Response(JSON.stringify(file({})), { status: 201 }));

  it('from the message box say so', async () => {
    const fetch = answer();
    vi.stubGlobal('fetch', fetch);
    storage();
    await uploadFile('a1', new File(['x'], 'a.txt'), 'chat');
    expect(fetch).toHaveBeenCalledWith('/api/assistants/a1/files?from=chat', expect.anything());
  });

  it('from the Files page do not', async () => {
    const fetch = answer();
    vi.stubGlobal('fetch', fetch);
    storage();
    await uploadFile('a1', new File(['x'], 'a.txt'));
    expect(fetch).toHaveBeenCalledWith('/api/assistants/a1/files', expect.anything());
  });
});

describe('a description written while the page is open', () => {
  it('has the list read again, for this assistant only', () => {
    const event = (over: object) => ({ type: 'notices', assistantId: 'a1', ...over }) as ChatEvent;
    expect(filesChanged(event({ files: true }), 'a1')).toBe(true);
    expect(filesChanged(event({ files: true }), 'a2')).toBe(false);
    expect(filesChanged(event({}), 'a1')).toBe(false);
    expect(filesChanged({ type: 'ping' }, 'a1')).toBe(false);
  });
});
