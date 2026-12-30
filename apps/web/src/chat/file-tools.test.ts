import type { ChatMessage, ToolCall } from '@app/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { OpenFile } from '../files/files';
import { startI18n } from '../i18n';
import { emptyChat, reduceChat } from './chat-state';
import { offeredPlace, offersComputer, Reply, sharedFiles, ToolLine } from './chat-view';
import { fileRemoved, onFileRemoved } from './removed-files';

beforeAll(() => startI18n(['en']));

const ARABIC = 'دليل-الموظف.txt';
const call = (over: Partial<ToolCall>): ToolCall => ({
  id: 'c1',
  name: 'file_share',
  offset: 0,
  status: 'done',
  summary: `Shared ${ARABIC}`,
  file: { id: 'f1', name: ARABIC, kind: 'text' },
  ...over,
});
const reply = (tools: ToolCall[], over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'r1',
  seq: 2,
  role: 'assistant',
  text: 'Here is the handbook.',
  status: 'complete',
  attempt: 1,
  error: null,
  tools,
  sources: [],
  continuable: false,
  delivery: null,
  createdAt: '2026-12-18T10:00:00.000Z',
  ...over,
});
const opening = (element: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(OpenFile.Provider, { value: () => {} }, element));

describe('a shared file under a reply', () => {
  it('shows the card that opens the preview, after what the reply wrote, and keeps the tool line', () => {
    const html = opening(createElement(Reply, { message: reply([call({})]), name: 'Nora' }));
    expect(html).toContain(`aria-label="Preview ${ARABIC}"`);
    expect(html.indexOf('Here is the handbook.')).toBeLessThan(html.indexOf('class="reply-files"'));
    expect(html).toContain(`Shared <bdi>${ARABIC}</bdi>`);
  });

  it('shows a deleted file as removed', () => {
    const html = opening(
      createElement(Reply, {
        message: reply([call({ file: { id: null, name: ARABIC, kind: 'text' } })]),
        name: 'Nora',
      }),
    );
    expect(html).toContain('class="file-card removed"');
    expect(html).toContain(`<bdi>${ARABIC}</bdi> · File removed`);
  });

  it('only counts shares that ended, with a file', () => {
    expect(sharedFiles(reply([call({ status: 'running' }), call({ id: 'c2', file: undefined })]))).toEqual([]);
    expect(sharedFiles(reply([call({ name: 'file_read' })]))).toEqual([]);
  });

  it('shows a file that the reply wrote and then changed once, under its newest name', () => {
    const wrote = call({ name: 'file_write', file: { id: 'f2', name: 'report.md', kind: 'markdown' } });
    const changed = call({ id: 'c2', name: 'file_edit', file: { id: 'f2', name: 'report.md', kind: 'markdown' } });
    expect(sharedFiles(reply([wrote, changed]))).toEqual([{ id: 'f2', name: 'report.md', kind: 'markdown' }]);
  });
});

describe('the line of a file read', () => {
  const read = call({ name: 'file_read', summary: `Read ${ARABIC}` });

  it('opens the preview of the file', () => {
    const html = opening(createElement(ToolLine, { call: read }));
    expect(html).toContain(`<button type="button" class="link-button" dir="auto">Read <bdi>${ARABIC}</bdi></button>`);
  });

  it('only names a deleted file', () => {
    const html = opening(
      createElement(ToolLine, { call: { ...read, file: { id: null, name: ARABIC, kind: 'text' } } }),
    );
    expect(html).not.toContain('link-button');
    expect(html).toContain(`Read <bdi>${ARABIC}</bdi>`);
  });

  it('shows a search of Files like a search, with its whole query', () => {
    const query = `${'travel insurance and the car policy for next year '.repeat(3)}2027`;
    const html = opening(
      createElement(ToolLine, {
        call: {
          id: 'c3',
          name: 'files_find',
          offset: 0,
          status: 'done',
          summary: `Looked in Files: ${query.slice(0, 60)}…`,
          query,
        },
      }),
    );
    expect(html).toContain('lucide-folder-search');
    expect(html).toContain('Full search');
  });
});

describe('a removed file of a call', () => {
  const removed = call({ file: { id: null, name: ARABIC, kind: 'text' } });
  const load = (messages: ChatMessage[], state = emptyChat) =>
    reduceChat(state, { type: 'loaded', view: { chatId: 'c1', messages, hasEarlier: false, summary: null } });
  const event = (state: typeof emptyChat, message: ChatMessage) =>
    reduceChat(state, { type: 'event', event: { type: 'message', chatId: 'c1', assistantId: 'a1', message } });

  it('shows as removed when a reload says so, though the page had its id', () => {
    const state = load([reply([removed])], load([reply([call({})])]));
    expect(state.messages[0]?.tools[0]?.file?.id).toBeNull();
    const html = opening(createElement(Reply, { message: state.messages[0] as ChatMessage, name: 'Nora' }));
    expect(html).toContain('class="file-card removed"');
    expect(html).not.toContain(`aria-label="Preview ${ARABIC}"`);
  });

  it('stays removed when a late copy of the same try still has it', () => {
    const state = event(load([reply([removed])]), reply([call({})]));
    expect(state.messages[0]?.tools[0]?.file?.id).toBeNull();
  });

  it('does not pass to a new try that reuses the call id', () => {
    const fresh = call({ file: { id: 'f2', name: ARABIC, kind: 'text' } });
    const state = event(load([reply([removed])]), reply([fresh], { attempt: 2 }));
    expect(state.messages[0]?.attempt).toBe(2);
    expect(state.messages[0]?.tools[0]?.file?.id).toBe('f2');
  });

  it('does not pass to another file on the same call', () => {
    const other = call({ file: { id: 'f3', name: 'other.txt', kind: 'text' } });
    const state = event(load([reply([removed])]), reply([other], { tools: [other, call({ id: 'c9' })] }));
    expect(state.messages[0]?.tools.find((item) => item.id === 'c1')?.file?.id).toBe('f3');
  });
});

describe('a file deleted on this page', () => {
  it('shows removed in every loaded message, person cards and calls, without a reload', () => {
    const person: ChatMessage = {
      ...reply([], { id: 'u1', seq: 1, role: 'user', text: 'Old question' }),
      files: [
        { id: 'f1', name: ARABIC, kind: 'text' },
        { id: 'f2', name: 'other.txt', kind: 'text' },
      ],
    };
    const old = reply([call({ id: 'c1', name: 'file_read' }), call({ id: 'c2' })], { id: 'r0', seq: 2 });
    const kept = reply([call({ file: { id: 'f2', name: 'other.txt', kind: 'text' } })], { id: 'r9', seq: 900 });
    let state = reduceChat(emptyChat, {
      type: 'loaded',
      view: { chatId: 'c1', messages: [person, old, kept], hasEarlier: false, summary: null },
    });
    state = reduceChat(state, { type: 'file-removed', fileId: 'f1' });
    expect(state.messages[0]?.files?.map((file) => file.id)).toEqual([null, 'f2']);
    expect(state.messages[1]?.tools.map((item) => item.file?.id)).toEqual([null, null]);
    expect(state.messages[2]).toBe(kept);
    expect(reduceChat(state, { type: 'file-removed', fileId: 'f9' })).toBe(state);
  });

  it('says on a loaded card that the file was changed or restored since', () => {
    const loaded = (file: object) => ({
      type: 'loaded' as const,
      view: {
        chatId: 'c1',
        messages: [reply([call({ name: 'file_write', file: { id: 'f1', name: 'a.md', kind: 'markdown', ...file } })])],
        hasEarlier: false,
        summary: null,
      },
    });
    const first = reduceChat(emptyChat, loaded({ version: 1 }));
    expect(reduceChat(first, loaded({ version: 1 })).messages[0]).toBe(first.messages[0]);
    const later = reduceChat(first, loaded({ version: 1, was: 'earlier' }));
    expect(later.messages[0]?.tools[0]?.file).toMatchObject({ version: 1, was: 'earlier' });
    expect(reduceChat(later, loaded({ version: 1 })).messages[0]?.tools[0]?.file?.was).toBeUndefined();
  });

  it('is told to every open chat', () => {
    const heard: string[] = [];
    const stop = onFileRemoved((id) => heard.push(id));
    fileRemoved('f1');
    stop();
    fileRemoved('f2');
    expect(heard).toEqual(['f1']);
  });
});

describe('the offer to add a place', () => {
  it('names the place of a reply that has ended', () => {
    const asked = call({ name: 'place_offer', file: undefined, placeOffer: 'Home' });
    expect(offeredPlace(reply([asked]))).toBe('Home');
    expect(offeredPlace(reply([asked], { status: 'streaming' }))).toBeUndefined();
    expect(offeredPlace(reply([call({})]))).toBeUndefined();
  });
});

describe('the offer to turn the computer on', () => {
  it('is made by a reply that has ended and whose work needed the computer', () => {
    const asked = call({ name: 'computer_offer', file: undefined, computerOffer: true });
    expect(offersComputer(reply([asked]))).toBe(true);
    expect(offersComputer(reply([asked], { status: 'streaming' }))).toBe(false);
    expect(offersComputer(reply([call({})]))).toBe(false);
  });
});
