import type { ChatMessage, ToolCall } from '@app/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeAll, expect, it } from 'vitest';
import { Reply, ToolLine } from '../chat/chat-view';
import { startI18n } from '../i18n';
import { FileCard, previewText } from './files';

beforeAll(() => startI18n(['en']));

const file = { id: 'f1' as string | null, name: 'طائرة.mp4', kind: 'video' as const };
const line = { id: 'c1', name: 'generate_video', offset: 0, status: 'done' as const, summary: 'Making a video: kite' };
const message = (more: Partial<ChatMessage>): ChatMessage => ({
  id: 'm1',
  seq: 1,
  role: 'assistant',
  text: '',
  status: 'complete',
  attempt: 1,
  error: null,
  tools: [],
  sources: [],
  continuable: false,
  delivery: null,
  createdAt: '2026-12-24T10:00:00.000Z',
  ...more,
});
const shown = (more: Partial<ChatMessage>) =>
  renderToStaticMarkup(
    createElement(MemoryRouter, null, createElement(Reply, { message: message(more), name: 'Kite' })),
  );
const routine = { kind: 'video' as const, videoId: 'v1', name: 'kite' };

it('plays a video that came, only when it is pressed, with its download', () => {
  const html = shown({ routine, text: 'A kite flies.', tools: [{ ...line, summary: 'Made it', file }] });
  expect(html).toContain('A kite flies.');
  expect(html).toContain('src="/api/files/f1/play#t=0.001"');
  expect(html).toContain('controls=""');
  expect(html.toLowerCase()).not.toContain('autoplay');
  expect(html).toContain('href="/api/files/f1/content"');
  // Its call is not a line of its own.
  expect(html).not.toContain('Made it');
  expect(shown({ routine, tools: [{ ...line, file: { ...file, id: null } }] })).toContain('file-card removed');
});

it('says why there is no video', () => {
  const html = shown({ routine: { ...routine, failed: 'Google could not make this video.' } });
  expect(html).toContain('Couldn’t make the video: kite');
  expect(html).toContain('Google could not make this video.');
  expect(html).not.toContain('<video');
});

it('offers Stop on the line only while the video is being made', () => {
  const html = (state: NonNullable<ToolCall['video']>['state']) =>
    renderToStaticMarkup(
      createElement(MemoryRouter, null, createElement(ToolLine, { call: { ...line, video: { id: 'v1', state } } })),
    );
  expect(html('running')).toContain('aria-label="Stop making this video"');
  for (const state of ['done', 'failed', 'stopped'] as const) expect(html(state)).not.toContain('Stop making');
  expect(html('done')).toContain('Finished');
});

it('shows one shared from Files as a card, which has no text to read', () => {
  expect(renderToStaticMarkup(createElement(FileCard, { file }))).toContain('file-card');
  expect(previewText({ id: 'f1', name: 'kite.mp4', kind: 'video' }).enabled).toBe(false);
});
