import type { WorkPlan } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeAll, describe, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { Approvals } from './approval-card';
import { RoutineCard } from './routine-card';

beforeAll(() => startI18n(['en']));

const card = (over: Partial<WorkPlan>) => {
  const after = {
    name: 'Snow report',
    message: 'Check the snow.',
    onlyWhenNeeded: false,
    endAfterReport: false,
    webhook: false,
    schedule: null,
    paused: false,
    done: false,
    ...over,
  } as WorkPlan;
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(
        MemoryRouter,
        null,
        createElement(
          Approvals.Provider,
          { value: { name: 'Nora', reload: () => {} } },
          createElement(RoutineCard, {
            proposal: { id: 'p1', assistantId: 'a1', timeZone: 'Asia/Riyadh', after },
            name: 'Nora',
            replyId: 'r1',
            active: true,
          }),
        ),
      ),
    ),
  );
};
const daily = {
  date: '2027-01-14',
  time: '07:00',
  repeat: { kind: 'daily' },
  next: ['2027-01-14T04:00:00Z'],
} as WorkPlan['schedule'];

describe('a proposed routine', () => {
  it('shows immediate delivery without a polling interval', () => {
    const html = card({
      check: {
        plugin: 'Pages',
        account: 'Work',
        pluginId: 'p',
        accountId: 'a',
        event: 'page.created',
        delivery: 'push',
        hash: 'h',
        input: {},
        every: 15,
      },
    });
    expect(html).toContain('As events arrive');
    expect(html).not.toContain('Every 15 minutes');
    expect(html).toContain('Approve and save');
  });
  it('asks separately for the exact event, account and filters', () => {
    const html = card({
      check: {
        plugin: 'Pages',
        account: 'Work',
        pluginId: 'p',
        accountId: 'a',
        event: 'page.created',
        delivery: 'poll',
        hash: 'h',
        input: { folder: 'Requests' },
        every: 30,
      },
    });
    for (const text of [
      'Pages (Work)',
      'page.created',
      'folder: Requests',
      'Every 30 minutes',
      'Tool permissions stay unchanged',
      'Approve and save',
    ])
      expect(html).toContain(text);
    expect(card({ schedule: daily })).not.toContain('Approve and save');
  });
  it('looks like its row: the time, how often, and when it comes next', () => {
    const html = card({ schedule: daily });
    expect(html).toMatch(/routine-time"[^>]*>7:00\sAM/);
    expect(html).toContain('Every day');
    expect(html).toMatch(/Next: Jan 14, 2027, 7:00\sAM/);
    expect(html).not.toContain('Paused');
  });

  it('says that it is paused, and of refused requests only where a service calls it', () => {
    for (const plan of [{ schedule: daily }, {}]) {
      const html = card({ ...plan, paused: true });
      expect(html).toContain('>Paused<');
      expect(html).not.toContain('refused');
    }
    expect(card({ webhook: true, paused: true })).toContain('refused');
  });

  it('names the page it watches, its full address and words that are there already', () => {
    const watch = { url: 'https://www.shop.example/kite?id=7', phrase: 'in stock', every: 60 };
    const html = card({ watch: { ...watch, title: 'Kites', says: true } });
    for (const part of ['When shop.example says “in stock”', 'Every hour', watch.url, 'Kites', 'already says this'])
      expect(html).toContain(part);
    const changes = card({ watch: { ...watch, phrase: null } });
    for (const part of ['When shop.example changes', 'Checking uses no AI']) expect(changes).toContain(part);
    // Not where it does not hold: a paused one checks nothing.
    expect(card({ watch: { ...watch, phrase: null }, paused: true })).not.toContain('Checking uses no AI');
  });

  it('shows which plugin it checks, with the tool, its arguments and what is there now', () => {
    const check = {
      plugin: 'Gmail',
      account: 'Work',
      tool: 'list_mail',
      input: { folder: 'inbox', max: 25 },
      every: 15,
    };
    const html = card({ check: { ...check, pluginId: 'p', accountId: 'a', hash: 'h', found: 3 } });
    for (const part of [
      'When Gmail (Work) has something new',
      'Every 15 minutes',
      'list_mail',
      'folder: inbox',
      'max: 25',
      '3 items',
      'only for new items',
    ])
      expect(html).toContain(part);
  });
});
