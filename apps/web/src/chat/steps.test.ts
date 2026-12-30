import { type ChatMessage, stateOf, type ToolCall } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeAll, describe, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { markAbove, Reply, replySteps } from './chat-view';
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
          writer: { id: 'n', kite: 'rokkaku-saffron', photo: null },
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
  it('have the moving mark while the assistant works, not while it writes, asks the person or is done', () => {
    const moves = (tools: ToolCall[], text = '', status: ChatMessage['status'] = 'streaming') =>
      replySteps({ text, tools, status } as ChatMessage).moves;
    expect(moves([])).toBe(true);
    expect(moves([call('a', { status: 'running' })])).toBe(true);
    expect(moves([call('a')], 'Here is')).toBe(false);
    expect(moves([call('a', { status: 'waiting' })])).toBe(false);
    expect(moves([call('a')], '', 'complete')).toBe(false);
  });

  it('leave the mark above a group’s reply still while they move, and Needs you while the person is asked', () => {
    const above = (tools: ToolCall[], text = '', status: ChatMessage['status'] = 'streaming') =>
      stateOf(markAbove({ text, tools, status } as ChatMessage));
    const asks = call('w', { status: 'waiting', approval: { id: 'x', action: 'send' } });
    expect(above([call('a', { status: 'running' })])).toBe('ready');
    expect(above([call('a')], 'Here is')).toBe('working');
    expect(above([asks])).toBe('needs-you');
    expect(above([asks, call('a', { status: 'running' })])).toBe('needs-you');
    expect(above([call('a')], 'Done', 'complete')).toBe('ready');
  });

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
    expect(page).toContain('data-state="working"');
    expect(page).toContain('working-outline');
    expect(page).toContain('0s');
    expect(page).not.toContain('spinner');
    expect(page).toContain('2 steps');
    // A single call has the same line.
    expect(html([call('contacts', { status: 'running' })], 'streaming', '')).toContain('1 step');
    // Once text follows, the line is a finished one.
    expect(html([call('contacts'), call('groups')], 'streaming')).toContain('Used <bdi>WhatsApp (Personal)</bdi>');
  });

  it('show one moving line: before the first step, and none while the person is asked', () => {
    const marks = (page: string) => page.split('data-state="working"').length - 1;
    expect(html([], 'streaming', '')).toContain('Nora is replying');
    const reminder = call('r', { reminder: { assistantId: 'a', id: 'r' } });
    expect(marks(html([], 'streaming', ''))).toBe(1);
    expect(marks(html([call('a'), call('b'), reminder, call('c')], 'streaming', ''))).toBe(1);
    expect(marks(html([call('a'), call('b'), reminder], 'streaming', ''))).toBe(1);
    expect(marks(html([call('a'), call('w', { status: 'waiting' })], 'streaming', ''))).toBe(0);
    expect(marks(html([call('a'), call('b')]))).toBe(0);
  });

  it('fold a background job with its Stop while the reply is written, and show it after', () => {
    const job = call('job', {
      name: 'computer_run',
      plugin: undefined,
      summary: 'In the background: `sleep 100`',
      computerNote: 'updated',
      computer: {
        command: 'sleep 100',
        exitCode: null,
        output: '',
        job: { id: 'j', state: 'running', startedAt: new Date().toISOString() },
      },
    });
    const writing = html([call('a'), job, call('b')], 'streaming', '');
    expect(writing).toContain('3 steps');
    expect(writing).toContain('>Stop this background job</button>');
    expect(writing).not.toContain('sleep 100');
    expect(writing).not.toContain('The computer was updated');
    const ended = html([call('a'), job, call('b')]);
    expect(ended).toContain('sleep 100');
    expect(ended).toContain('>Stop</button>');
  });
});
