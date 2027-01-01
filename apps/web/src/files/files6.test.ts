import type { AssistantDetail, ChatEvent, FileView } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DescribeFiles, saveDescribeFiles } from '../app/assistant-settings';
import { DescribeForm, filesChanged } from '../app/files-page';
import { startI18n } from '../i18n';
import { discardUnsent, uploadFile } from './files';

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
const form = (over: Partial<FileView>, assistantName?: string) =>
  renderToStaticMarkup(
    createElement(DescribeForm, { file: file(over), assistantName, onClose: nothing, onSave: async () => {} }),
  );

describe('a description written by the assistant', () => {
  it('says who wrote it under the text', () => {
    expect(form({ descriptionBy: 'assistant' }, 'Nora')).toContain('<bdi>Written by Nora</bdi> · 35 of 300 characters');
    expect(form({ descriptionBy: 'assistant' })).toContain('<bdi>Written by an assistant</bdi> · ');
  });

  it('has no label when the person wrote it', () => {
    expect(form({ descriptionBy: 'person' }, 'Nora')).not.toContain('Written by');
    expect(form({ descriptionBy: undefined }, 'Nora')).not.toContain('Written by');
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

describe('where new files go to be described', () => {
  const line = (view: { on: boolean; text: string | null; pictures: string | null } | null) => {
    const client = new QueryClient();
    if (view) client.setQueryData(['describing', 'a1'], view);
    const assistant = { id: 'a1', name: 'Nora', spaceId: 's1', describeFiles: true } as AssistantDetail;
    return renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(MemoryRouter, null, createElement(DescribeFiles, { assistant })),
      ),
    );
  };

  it('names the one model', () => {
    for (const pictures of ['GPT-5.5 mini', null])
      expect(line({ on: true, text: 'GPT-5.5 mini', pictures })).toContain(
        'Parts of each file, or the whole picture, go to GPT-5.5 mini.',
      );
  });

  it('names both models when pictures go to another', () => {
    expect(line({ on: true, text: 'GPT-5.5 mini', pictures: 'Claude Sonnet 5.5' })).toContain(
      'Parts of each file go to GPT-5.5 mini; pictures go whole to Claude Sonnet 5.5.',
    );
  });

  it('says nothing while describing is off or the models are not known', () => {
    expect(line({ on: false, text: 'A', pictures: 'B' })).not.toContain('Parts of each file');
    expect(line({ on: true, text: null, pictures: null })).not.toContain('Parts of each file');
    expect(line(null)).not.toContain('Parts of each file');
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

  it('from the Files page say so too', async () => {
    const fetch = answer();
    vi.stubGlobal('fetch', fetch);
    storage();
    await uploadFile('a1', new File(['x'], 'a.txt'), 'files');
    expect(fetch).toHaveBeenCalledWith('/api/assistants/a1/files?from=files', expect.anything());
  });

  it('taken off the message are deleted only while unsent, and a failure is quiet', async () => {
    const fetch = vi.fn(async () => new Response('{}', { status: 500 }));
    vi.stubGlobal('fetch', fetch);
    storage();
    await discardUnsent('f1');
    expect(fetch).toHaveBeenCalledWith('/api/files/f1/unsent', expect.objectContaining({ method: 'DELETE' }));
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
