import type { ServerStatusView, StatusComputer, StatusStorage } from '@app/contracts';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { Status } from './status-page';

beforeAll(() => startI18n(['en']));

const GIB = 1024 ** 3;
const computer = (over: Partial<StatusComputer>): StatusComputer => ({
  assistantId: 'a',
  name: 'Atlas',
  kite: null,
  person: 'Maya',
  state: 'awake',
  cpus: 0.8,
  memory: 2.9 * GIB,
  cpuLimit: 2,
  memoryLimit: 4 * GIB,
  ...over,
});
const view: ServerStatusView = {
  cpus: { total: 8, used: 5 },
  memory: { total: 32 * GIB, used: 18.6 * GIB },
  load: 5.8,
  storage: { total: 500e9, used: 312e9 },
  off: null,
  computers: [
    computer({}),
    computer({ assistantId: 'r', name: 'Reed', person: 'Omar', state: 'asleep', cpus: null, memory: null }),
    computer({ assistantId: 's', name: 'Scout', cpus: 3.1, memory: 7.6 * GIB, cpuLimit: 4, memoryLimit: 8 * GIB }),
  ],
  parts: [{ part: 'database', cpus: 0.2, memory: 1.4 * GIB }],
};
const measured: StatusStorage = { computers: { a: 22e9, r: 41e9, s: 64e9 }, parts: { database: 12e9 } };
const page = (over: Partial<ServerStatusView> = {}, storage: StatusStorage | null | undefined = measured) =>
  renderToStaticMarkup(h(Status, { view: { ...view, ...over }, storage }));

it('shows the whole server', () => {
  const html = page();
  for (const words of ['63%', '5 of 8 CPUs', '58%', '18.6 GB of 32 GB', '5.8', 'Keeps up until 8', '312 GB of 500 GB'])
    expect(html).toContain(words);
  expect(html).not.toContain('Almost full');
});

it('lists computers and parts with the most memory first', () => {
  const html = page();
  const places = ['Scout', 'Atlas', 'Database', 'Reed'].map((name) => html.indexOf(name));
  expect(places).toEqual([...places].sort((a, b) => a - b));
  for (const words of ['Maya', 'Omar', '3.1 of 4', '7.6 GB of 8 GB', '64 GB', 'Asleep', 'Not in use', 'Part of Yana'])
    expect(html).toContain(words);
});

it('warns in words from 90%, and when the load is more than the CPUs can do', () => {
  expect(page().split('Memory almost full')).toHaveLength(2);
  expect(page({ computers: [computer({ memory: 3.5 * GIB })] })).not.toContain('Memory almost full');
  expect(page({ load: 8.1 })).toContain('More than its 8 CPUs can do');
  expect(page({ storage: { total: 500e9, used: 450e9 } })).toContain('Almost full: 450 GB of 500 GB');
});

it('tells apart what is being measured and what could not be', () => {
  expect(page({}, null)).toContain('Measuring…');
  expect(page({}, undefined)).not.toContain('Measuring…');
  expect(page({ computers: [computer({ memory: null })] })).toContain('Not measured');
});

it('keeps the totals and says why there is no table when computers are off', () => {
  const html = page({ off: 'not-set-up', computers: [], parts: [] });
  expect(html).toContain('18.6 GB of 32 GB');
  expect(html).toContain('Computers are off on this server');
  expect(html).not.toContain('<table');
});
