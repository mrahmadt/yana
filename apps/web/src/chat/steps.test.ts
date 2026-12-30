import type { ChatMessage, ToolCall } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeAll, describe, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { Reply } from './chat-view';
import { foldSteps } from './steps';

beforeAll(() => startI18n(['en']));

const whatsapp = { id: 'p1', name: 'WhatsApp (Personal)' };
const call = (id: string, more: Partial<ToolCall> = {}): ToolCall => ({
  id,
  name: 'plugin_tool',
  offset: 0,
  status: 'done',
  summary: `Used ${id} of WhatsApp (Personal)`,
  plugin: whatsapp,
  ...more,
});
const ids = (calls: ToolCall[], pictures: string[] = []) =>
  foldSteps(calls, ({ id }) => pictures.includes(id)).map((group) => group.map(({ id }) => id));
const html = (tools: ToolCall[], status: ChatMessage['status'] = 'complete', text = 'Sent!') =>
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(
        MemoryRouter,
        null,
        createElement(Reply, {
          name: 'Nora',
          message: {
            id: 'm1',
            seq: 1,
            role: 'assistant',
            text,
            status,
            attempt: 1,
            tools,
            sources: [],
          } as unknown as ChatMessage,
        }),
      ),
    ),
  );

describe('foldSteps', () => {
  it('folds plain calls in a row and leaves what the person needs in view', () => {
    const reminder = call('r', { reminder: { assistantId: 'a', id: 'r' } });
    expect(ids([call('a'), call('b'), reminder, call('c')])).toEqual([['a', 'b'], ['r'], ['c']]);
    const waiting = call('w', { status: 'waiting' });
    const video = call('v', { video: { id: 'v', state: 'running' } });
    const look = call('l', { name: 'screen_look', screenPicture: 's' });
    const view = call('u', { pluginView: 'u' });
    expect(ids([waiting, video, look, view])).toEqual([['w'], ['v'], ['l'], ['u']]);
    expect(ids([call('a'), call('b')], ['a'])).toEqual([['a'], ['b']]);
  });
});

describe('the steps of a reply', () => {
  it('are one closed line that names the plugin they all used', () => {
    const page = html([call('contacts'), call('groups'), call('send_text')]);
    expect(page).toContain('Used <bdi>WhatsApp (Personal)</bdi>');
    expect(page).toContain('3 steps');
    expect(page).toContain('aria-expanded="false"');
    expect(page).not.toContain('send_text');
  });

  it('name no plugin when they used several, and one call keeps its own line', () => {
    const page = html([call('contacts'), call('search', { plugin: undefined })]);
    expect(page).toContain('2 steps');
    expect(page).not.toContain('WhatsApp');
    expect(html([call('contacts')])).toContain('Used contacts of WhatsApp (Personal)');
  });

  it('say what failed and what was not allowed', () => {
    const denied = call('send', { status: 'failed', approval: { id: 'x', action: 'send', decision: 'denied' } });
    const page = html([call('contacts'), call('groups', { status: 'failed' }), denied]);
    expect(page).toContain('1 failed · 1 not done · ');
  });

  it('say what the assistant does now while the reply is written', () => {
    const page = html([call('contacts'), call('groups', { status: 'running' })], 'streaming', '');
    expect(page).toContain('Used groups of');
    expect(page).not.toContain('Used contacts of');
    expect(page).toContain('spinner');
    expect(page).toContain('2 steps');
    // Once text follows, the line is a finished one.
    expect(html([call('contacts'), call('groups')], 'streaming')).toContain('Used <bdi>WhatsApp (Personal)</bdi>');
  });
});
