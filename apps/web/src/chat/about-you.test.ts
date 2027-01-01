import type { AboutYouCard as Card, ChatMessage, ChatView, ToolCall } from '@app/contracts';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import { startI18n } from '../i18n';
import { AboutYouCard, answerAboutYou } from './about-you-card';
import { Approvals } from './approval-card';
import { emptyChat, reduceChat } from './chat-state';
import { Reply } from './chat-view';

beforeAll(() => startI18n(['en']));

const nothing = () => {};
const addition: Card = { id: 's1', content: 'Vegetarian; I don’t eat meat or fish.' };
const change: Card = { id: 's2', content: 'I live in Jeddah.', replaces: 'I live in Riyadh.' };
const call = (aboutYou: Card, over: Partial<ToolCall> = {}): ToolCall => ({
  id: 'c1',
  name: 'about_you_suggest',
  offset: 6,
  status: 'done',
  summary: 'Suggested to the person',
  aboutYou,
  ...over,
});
const reply = (tools: ToolCall[], over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'r1',
  seq: 2,
  role: 'assistant',
  text: 'Noted.',
  status: 'complete',
  attempt: 1,
  error: null,
  tools,
  sources: [],
  continuable: false,
  delivery: null,
  createdAt: '2026-12-19T10:00:00Z',
  ...over,
});
const inChat = (element: ReactElement, merge: (message: ChatMessage) => void = nothing) =>
  renderToStaticMarkup(
    createElement(
      MemoryRouter,
      null,
      createElement(Approvals.Provider, { value: { name: 'Nora', reload: nothing, merge } }, element),
    ),
  );
const drawn = (card: Card, initial?: Parameters<typeof AboutYouCard>[0]['initial']) =>
  inChat(createElement(AboutYouCard, { card, initial }));

describe('the About you card', () => {
  it('shows a waiting addition where its call was, with Add and Dismiss', () => {
    const html = inChat(createElement(Reply, { message: reply([call(addition)]), name: 'Nora' }));
    expect(html).toContain('<li class="tool-line approval"><section class="approval-card"');
    expect(html).toContain('Add to About you');
    expect(html).toContain('Every assistant in every space reads About you.');
    expect(html).toContain('<p class="reminder-text" dir="auto">Vegetarian; I don’t eat meat or fish.</p>');
    expect(html).toContain('Nothing is saved until you press Add. This waits while you keep chatting.');
    expect(html).toMatch(/class="button primary[^"]*"[^>]*>Add<\/button>/);
    expect(html).toMatch(/>Dismiss<\/button>/);
    expect(html).not.toContain('Suggested to the person');
    expect(html.indexOf('Noted.')).toBeLessThan(html.indexOf('Add to About you'));
  });

  it('says that the assistant remembers the line, when it does, and that it still does after Dismiss', () => {
    const html = drawn({ ...addition, kept: true });
    expect(html).toContain('Share this with all your assistants?');
    expect(html).toContain('Nora remembers this. Add moves it to About you');
    expect(html).not.toContain('Nothing is saved');
    expect(drawn({ ...change, kept: true })).toContain('Nora remembers this. Change moves it to About you');
    expect(drawn({ ...addition, kept: true, decision: 'dismissed' })).toContain(
      'Not added to About you. Nora still remembers it.',
    );
  });

  it('shows a waiting change as the line that goes (Now) and the line that comes (Instead), with Change', () => {
    const html = drawn(change);
    expect(html).toContain('Change About you');
    expect(html).toContain(
      '<span class="label">Now</span><p class="reminder-text" dir="auto">I live in Riyadh.</p></div><div class="tight"><span class="label">Instead</span><p class="reminder-text" dir="auto">I live in Jeddah.</p>',
    );
    expect(html).toMatch(/class="button primary[^"]*"[^>]*>Change<\/button>/);
    expect(html).toContain('Nothing is saved until you press Change.');
  });

  it('shows the answered lines, with the link to About you for an added or changed line', () => {
    const added = drawn({ ...addition, decision: 'added' });
    expect(added).toContain('Added to About you: <bdi>Vegetarian; I don’t eat meat or fish.</bdi>');
    expect(added).toContain('<a href="/settings/account/about-you" data-discover="true">About you</a>');
    expect(added).not.toContain('approval-card');
    const changed = drawn({ ...change, decision: 'added' });
    expect(changed).toContain('Changed in About you: <bdi>I live in Jeddah.</bdi>');
    const dismissed = drawn({ ...addition, decision: 'dismissed' });
    expect(dismissed).toContain('Not added to About you.');
    expect(dismissed).not.toContain('<a ');
  });

  it('shows a refusal’s line inside the card above the buttons, and stays answerable', () => {
    const html = drawn(change, { error: 'About you has changed, and this line is no longer there.' });
    expect(html).toMatch(
      /<p role="alert" class="field-error">About you has changed, and this line is no longer there\.<\/p><div class="approval-actions">/,
    );
    expect(html).not.toContain('disabled');
  });

  it('keeps an Arabic line in its own direction', () => {
    const arabic = { id: 's3', content: 'نباتي، لا آكل اللحوم ولا الأسماك.' };
    expect(drawn(arabic)).toContain('<p class="reminder-text" dir="auto">نباتي، لا آكل اللحوم ولا الأسماك.</p>');
    expect(drawn({ ...arabic, decision: 'added' })).toContain(
      'Added to About you: <bdi>نباتي، لا آكل اللحوم ولا الأسماك.</bdi>',
    );
  });
});

// The card's buttons, as drawn, to press them.
type Props = { children?: ReactNode; onClick?: () => void };
let tree: ReactNode = null;
function Capture({ card }: { card: Card }) {
  tree = AboutYouCard({ card });
  return tree;
}

describe('answering the card', () => {
  it('sends add or dismiss and gives the reply as it is now, or the server’s line', async () => {
    const message = reply([call({ ...addition, decision: 'added' })]);
    const request = vi.fn(async () => ({ message }));
    expect(await answerAboutYou('s1', 'add', request as never)).toEqual({ message });
    await answerAboutYou('s1', 'dismiss', request as never);
    expect(request.mock.calls).toEqual([
      ['POST', '/api/about-you-suggestions/s1', { decision: 'add' }],
      ['POST', '/api/about-you-suggestions/s1', { decision: 'dismiss' }],
    ]);
    const refused = vi.fn(async () => {
      throw new ApiError('This request was already answered.', 409);
    });
    expect(await answerAboutYou('s1', 'add', refused as never)).toEqual({ line: 'This request was already answered.' });
  });

  const press = async (card: Card) => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ message: reply([]) }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: nothing, removeItem: nothing });
    const merge = vi.fn();
    inChat(createElement(Capture, { card }), merge);
    const buttons: ReactElement<Props>[] = [];
    const walk = (node: ReactNode) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!isValidElement<Props>(node)) return;
      if (node.props.onClick) buttons.push(node);
      walk(node.props.children);
    };
    walk(tree);
    return { buttons, fetch, merge };
  };
  const bodies = (fetch: ReturnType<typeof vi.fn>) =>
    fetch.mock.calls.map((args) => {
      const [path, init] = args as unknown as [string, RequestInit];
      return [path, JSON.parse(String(init.body))];
    });

  it('wires Add, Change and Dismiss to their decisions, and puts the answered reply into the chat', async () => {
    const add = await press(addition);
    add.buttons[0]?.props.onClick?.();
    await vi.waitFor(() => expect(add.merge).toHaveBeenCalledOnce());
    expect(bodies(add.fetch)).toEqual([['/api/about-you-suggestions/s1', { decision: 'add' }]]);
    const changed = await press(change);
    changed.buttons[0]?.props.onClick?.();
    await vi.waitFor(() => expect(changed.fetch).toHaveBeenCalledOnce());
    expect(bodies(changed.fetch)).toEqual([['/api/about-you-suggestions/s2', { decision: 'add' }]]);
    const dismiss = await press(addition);
    dismiss.buttons[1]?.props.onClick?.();
    await vi.waitFor(() => expect(dismiss.fetch).toHaveBeenCalledOnce());
    expect(bodies(dismiss.fetch)).toEqual([['/api/about-you-suggestions/s1', { decision: 'dismiss' }]]);
    vi.unstubAllGlobals();
  });
});

describe('the chat’s copy of a card', () => {
  const view = (messages: ChatMessage[]): ChatView =>
    ({ chatId: 'c1', messages, hasEarlier: false, summary: null }) as unknown as ChatView;
  const loaded = (messages: ChatMessage[]) => reduceChat(emptyChat, { type: 'loaded', view: view(messages) });
  const heard = (state: ReturnType<typeof loaded>, message: ChatMessage) =>
    reduceChat(state, { type: 'event', event: { type: 'message', chatId: 'c1', assistantId: 'a1', message } });
  const decisionOf = (state: ReturnType<typeof loaded>, id = 'r1') =>
    state.messages.find((message) => message.id === id)?.tools[0]?.aboutYou?.decision;

  it('takes an answer by the suggestion’s id, also into a copy of the reply the chat already has', () => {
    const state = loaded([reply([call(addition)])]);
    expect(decisionOf(heard(state, reply([call({ ...addition, decision: 'dismissed' })])))).toBe('dismissed');
  });

  it('leaves out an answered card of a reply the chat has not loaded', () => {
    const state = loaded([reply([call(addition)])]);
    const older = reply([call({ ...change, decision: 'added' })], { id: 'r0', seq: 1 });
    expect(heard(state, older).messages.map((message) => message.id)).toEqual(['r1']);
  });

  it('never clears a known decision when a later copy comes without one', () => {
    const state = heard(loaded([reply([call(addition)])]), reply([call({ ...addition, decision: 'added' })]));
    expect(decisionOf(state)).toBe('added');
    // A later copy, with one call more, that still carries the card as waiting.
    const later = reply([call(addition), call(change, { id: 'c2', aboutYou: undefined, name: 'remember' })]);
    expect(decisionOf(heard(state, later))).toBe('added');
    expect(decisionOf(reduceChat(state, { type: 'loaded', view: view([reply([call(addition)])]) }))).toBe('added');
  });
});
