import type { PluginToolView } from '@app/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { ToolRules, ToolSummary } from './parts';

beforeAll(() => startI18n(['en']));

const tool = (name: string, over: Partial<PluginToolView> = {}): PluginToolView => ({
  id: name,
  name,
  description: `Does ${name}`,
  readOnly: false,
  leftOut: null,
  rules: { work: 'ask' },
  ...over,
});
const tools = [
  tool('delete'),
  tool('search', { readOnly: true, rules: { work: 'allow' } }),
  tool('odd', { leftOut: 'Its input is not described.' }),
];
const page = (some: PluginToolView[], account?: { id: string }) =>
  renderToStaticMarkup(createElement(ToolRules, { tools: some, account, onRule: async () => {} }));

describe('a plugin’s tools', () => {
  it('stand in groups: only read, can change things, not offered', () => {
    const html = page(tools, { id: 'work' });
    const order = ['Say they only read', 'search', 'Can change things', 'delete', 'Not offered to assistants', 'odd'];
    const places = order.map((words) => html.indexOf(words));
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(places).not.toContain(-1);
  });

  it('have a rule each, but not one that is not offered or without an account', () => {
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
    expect(html).toContain('Its input is not described.');
  });
});
