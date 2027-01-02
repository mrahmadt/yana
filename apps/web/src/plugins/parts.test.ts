import type { PluginToolView } from '@app/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { reachesSides, ToolRules, ToolSummary } from './parts';

beforeAll(() => startI18n(['en']));

const tool = (name: string, over: Partial<PluginToolView> = {}): PluginToolView => ({
  id: name,
  name,
  description: `Does ${name}`,
  readOnly: false,
  rules: { work: 'ask' },
  ...over,
});
const tools = [tool('delete'), tool('search', { readOnly: true, rules: { work: 'allow' } })];
const page = (some: PluginToolView[], account?: { id: string }) =>
  renderToStaticMarkup(createElement(ToolRules, { tools: some, account, onRule: async () => {} }));

describe('a plugin’s tools', () => {
  it('stand in groups: only read, can change things', () => {
    const html = page(tools, { id: 'work' });
    const order = ['Say they only read', 'search', 'Can change things', 'delete'];
    const places = order.map((words) => html.indexOf(words));
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(places).not.toContain(-1);
  });

  it('have a rule each, but none without an account', () => {
    expect(page(tools, { id: 'work' }).match(/<fieldset/g)).toHaveLength(2);
    expect(page(tools)).not.toContain('<fieldset');
  });

  it('get a search box when they are many', () => {
    expect(page(tools)).not.toContain('type="search"');
    expect(page(Array.from({ length: 11 }, (_, n) => tool(`t${n}`)))).toContain('Search 11 tools');
  });

  it('say how many of each a plugin brings before it is added', () => {
    const html = renderToStaticMarkup(createElement(ToolSummary, { tools }));
    expect(html).toContain('Does search.');
  });
});

describe('a plugin’s picture', () => {
  const picture = (solid: (x: number, y: number) => boolean) =>
    Array.from({ length: 32 * 32 }, (_, n) => [0, 0, 0, solid(n % 32, Math.floor(n / 32)) ? 255 : 0]).flat();

  it('fills its tile when it has a background of its own, also a round one', () => {
    expect(reachesSides(picture(() => true))).toBe(true);
    expect(reachesSides(picture((x, y) => Math.hypot(x - 15.5, y - 15.5) < 16))).toBe(true);
  });

  it('keeps its margin when a side is free', () => {
    expect(reachesSides(picture((x, y) => x > 4 && x < 27 && y > 4 && y < 27))).toBe(false);
    expect(reachesSides(picture((_, y) => y > 8 && y < 24))).toBe(false);
  });
});
