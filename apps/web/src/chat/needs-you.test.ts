import type { ChatMessage, ToolCall } from '@app/contracts';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { Approvals } from './approval-card';
import { Reply } from './chat-view';
import { OpenScreen } from './needs-you-card';

beforeAll(() => startI18n(['en']));

const nothing = () => {};
const look: ToolCall = {
  id: 'c1',
  name: 'screen_look',
  offset: 0,
  status: 'done',
  summary: 'Looked at the screen',
  screenPicture: 'p1',
};
const act: ToolCall = {
  id: 'c2',
  name: 'screen_act',
  offset: 0,
  status: 'done',
  summary: 'Clicked at 700, 395 · typed “Eggs”',
  screenPicture: 'p2',
};
const needsYou: ToolCall = {
  id: 'c3',
  name: 'computer_needs_you',
  offset: 0,
  status: 'waiting',
  summary: 'Waiting for you on the computer',
  approval: { id: 'ap1', action: 'help on the computer', detail: 'Please solve the CAPTCHA.', needsYou: true },
};
const reply = (tools: ToolCall[]): ChatMessage => ({
  id: 'r1',
  seq: 2,
  role: 'assistant',
  text: '',
  status: 'streaming',
  attempt: 1,
  error: null,
  tools,
  sources: [],
  continuable: false,
  delivery: null,
  createdAt: '2026-12-21T10:00:00Z',
});
const inChat = (element: ReactElement, screen = true) =>
  renderToStaticMarkup(
    createElement(
      OpenScreen.Provider,
      { value: screen ? nothing : null },
      createElement(Approvals.Provider, { value: { name: 'Lina', reload: nothing } }, element),
    ),
  );

describe('the screen in the chat', () => {
  it('shows a look’s picture under its line, and an action’s behind Screen', () => {
    const html = inChat(createElement(Reply, { message: { ...reply([look, act]), status: 'complete' }, name: 'Lina' }));
    expect(html).toContain('href="/api/screen-pictures/p1"');
    expect(html).not.toContain('src="/api/screen-pictures/p2"');
    expect(html).toMatch(/aria-expanded="false"[^>]*>Screen/);
  });

  it('asks on a Needs you card with the reason, the newest picture and three answers', () => {
    const html = inChat(createElement(Reply, { message: reply([look, act, needsYou]), name: 'Lina' }));
    expect(html).toContain('<bdi>Lina</bdi> needs you on the computer');
    expect(html).toContain('Please solve the CAPTCHA.');
    expect(html).toContain('src="/api/screen-pictures/p2"');
    expect(html).toContain('A new message counts as Skip.');
    expect(html).toMatch(/class="button primary[^"]*"[^>]*>.*Take control<\/button>/);
    expect(html).toMatch(/>I’m done<\/button>/);
    expect(html).toMatch(/>Skip<\/button>/);
    expect(html).not.toContain('Waiting for you on the computer');
  });

  it('has no Take control where the screen cannot open', () => {
    const html = inChat(createElement(Reply, { message: reply([needsYou]), name: 'Lina' }), false);
    expect(html).not.toContain('Take control');
    expect(html).toMatch(/>I’m done<\/button>/);
  });
});
