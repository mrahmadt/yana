import type { OpenWorkItem, ToolCall } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import { ChatAssistant, ToolLine } from '../chat/chat-view';
import { startI18n } from '../i18n';
import en from '../locales/en.json';
import { assistantTab } from './data';
import { changeOpenWork, type OpenWorkChange, OpenWorkList, openWorkChanger, outcomeOf } from './open-work-page';
import { ASSISTANT_PAGES } from './settings-nav';

// A date of another year shows its year, so the day of these tests is fixed.
beforeAll(() => {
  vi.useFakeTimers({ now: new Date('2026-12-16T09:00:00Z'), toFake: ['Date'] });
  return startI18n(['en']);
});
afterAll(() => vi.useRealTimers());

const item = (over: Partial<OpenWorkItem>): OpenWorkItem => ({
  id: 'i1',
  title: 'Compare the three laptops',
  notes: 'Waiting for Omar’s budget.',
  status: 'open',
  createdAt: '2026-12-15T09:00:00Z',
  doneAt: null,
  ...over,
});
const items = [
  item({}),
  item({ id: 'i2', title: 'Plan the Istanbul weekend', notes: 'Two nights, near Galata.' }),
  item({ id: 'i3', title: 'Find a gift for Layla', notes: '', status: 'done', doneAt: '2026-12-17T12:00:00Z' }),
];
const draw = (props: Partial<Parameters<typeof OpenWorkList>[0]> = {}) =>
  renderToStaticMarkup(createElement(OpenWorkList, { name: 'Nora', items, onChange: () => {}, ...props }));

// The elements the page draws, to press them as a person would.
type Props = {
  children?: ReactNode;
  onClick?: () => void;
  onChange?: (event: { target: { checked: boolean } }) => void;
  items?: { label: string; onSelect: () => void }[];
  checked?: boolean;
  label?: string;
  action?: (open: boolean) => ReactNode;
};
let drawn: ReactNode = null;
function Capture(props: Parameters<typeof OpenWorkList>[0]) {
  drawn = OpenWorkList(props);
  return drawn;
}
// The Done heading's action is drawn as with Done opened.
function elements(
  onChange: (change: OpenWorkChange) => void,
  props: Partial<Parameters<typeof OpenWorkList>[0]> = {},
): ReactElement<Props>[] {
  renderToStaticMarkup(createElement(Capture, { name: 'Nora', items, onChange, ...props }));
  const found: ReactElement<Props>[] = [];
  const walk = (node: ReactNode) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!isValidElement<Props>(node)) return;
    found.push(node);
    walk(node.props.action?.(true));
    walk(node.props.children);
  };
  walk(drawn);
  return found;
}

describe('the Open work page', () => {
  it('shows an item’s reminder in the space’s time, and paused when it is paused', () => {
    const schedule = { date: '2027-01-03', time: '09:00', start: null, repeat: null, enabled: true, done: false };
    const withReminder = [
      item({ reminder: { ...schedule, occurrenceId: 'o1' } }),
      item({
        id: 'i2',
        title: 'Plan the Istanbul weekend',
        reminder: { ...schedule, enabled: false, occurrenceId: 'o2' },
      }),
    ];
    const html = draw({ items: withReminder, timeZone: 'Asia/Riyadh' });
    expect(html).toContain('Reminder: <time dateTime="2027-01-03T09:00">Sun, Jan 3, 2027 · 9:00 AM</time>');
    expect(html).toContain('Reminder: <time dateTime="2027-01-03T09:00">Sun, Jan 3, 2027 · 9:00 AM · Paused</time>');
    expect(draw()).not.toContain('Reminder:');
  });

  it('shows the open items, then the done ones folded away in a closed row', () => {
    const html = draw();
    expect(html).toContain('<h1>Open work</h1>');
    expect(html).toContain('What <bdi>Nora</bdi> has promised to do for you and has not finished.');
    expect(html).toContain('Open · 2');
    expect(html.indexOf('Compare the three laptops')).toBeLessThan(html.indexOf('Plan the Istanbul weekend'));
    expect(html).toContain('Waiting for Omar’s budget.');
    expect(html).toContain('Added Tue, Dec 15');
    expect(html).toMatch(/<button type="button" class="button tonal disclosure" aria-expanded="false"[^>]*>Done · 1/);
    // The toggle is the first button of the Done card, where focus goes back to; Clear done shows only once opened.
    expect(html).toMatch(
      /<div id="open-work-done"[^>]*>(<div[^>]*>)*<button type="button" class="button tonal disclosure"/,
    );
    // The done rows are there, hidden until opened, each with the day it was done and no day added.
    const folded = html.slice(html.indexOf('Done · 1'));
    expect(folded).toMatch(/<div id="[^"]+" hidden="" class="stack">/);
    expect(folded).not.toContain('Clear done');
    expect(folded).toContain('<li class="done">');
    expect(folded).toContain('Find a gift for Layla');
    expect(folded).toContain('Done Thu, Dec 17');
    expect(folded).not.toContain('Added');
    expect(folded).toContain('Done items leave this list after 30 days.');
    expect(html.indexOf('Plan the Istanbul weekend')).toBeLessThan(html.indexOf('Find a gift for Layla'));
  });

  it('shows the empty state, with an Arabic name in its own direction', () => {
    const html = draw({ name: 'نورة', items: [] });
    expect(html).toContain('<h2 id="open-work-open">Nothing open</h2>');
    expect(html).toContain('When <bdi>نورة</bdi> promises to do something later, it appears here.');
    expect(html).not.toContain('Done ·');
  });

  it('draws a failed change’s line in its own row, or by Clear done, and none at the top', () => {
    const reopen: OpenWorkChange = { kind: 'status', item: items[2] as OpenWorkItem, status: 'open' };
    const { failed } = outcomeOf(items, reopen, { ok: false, line: 'Open work is full.' });
    const html = draw({ failed });
    const start = html.indexOf('<li class="done">');
    const row = html.slice(start, html.indexOf('</li>', start));
    expect(row).toContain('<p class="field-error open-work-notes" role="alert">Open work is full.</p>');
    expect(html.split('Open work is full.')).toHaveLength(2);
    const failedClear = outcomeOf(items, { kind: 'clear' }, { ok: false, line: 'Try again.' }).failed;
    const done = elements(() => {}, { failed: failedClear }).find((element) => element.props.action);
    expect(renderToStaticMarkup(done?.props.action?.(false))).toBe('');
    expect(renderToStaticMarkup(done?.props.action?.(true))).toMatch(
      /id="open-work-clear"[\s\S]*Clear done<\/button><p class="field-error" role="alert">Try again.<\/p>$/,
    );
  });

  it('says when the list could not be read, with Try again, above the list it still shows', () => {
    const html = draw({ readFailed: true });
    // Focus finds Try again by its id after a failed re-read.
    expect(html).toMatch(/<button type="button" id="open-work-retry"[^>]*>Try again<\/button>/);
    expect(html).toMatch(/Open work could not be read\.<div><button[^>]*>Try again<\/button>/);
    expect(html.indexOf('Open work could not be read.')).toBeLessThan(html.indexOf('Compare the three laptops'));
    expect(draw({ items: [], readFailed: true })).not.toContain('Nothing open');
    expect(draw()).not.toContain('could not be read');
  });

  it('puts each checkbox in a label with its title, and lets titles and notes take their own direction', () => {
    const html = draw();
    expect(html).toContain(
      '<label class="check"><input id="open-work-check-i1" type="checkbox"/><span class="open-work-title" dir="auto">Compare the three laptops</span></label>',
    );
    expect(html).toContain('<p class="supporting open-work-notes" dir="auto">Waiting for Omar’s budget.</p>');
  });

  it('is a tab of the assistant and no longer a page of Settings, with counted texts in both forms', () => {
    expect(ASSISTANT_PAGES.map((page) => page.path)).not.toContain('open-work');
    expect(assistantTab('s1', 'a1', 'open-work')).toBe('/s/s1/a/a1/open-work');
    expect(Object.keys(en.openWork)).toEqual(
      expect.arrayContaining(['open_one', 'open_other', 'done_one', 'done_other']),
    );
    expect(draw({ items: [items[0] as OpenWorkItem, items[2] as OpenWorkItem] })).toContain('Open · 1');
  });

  it('ticks an item done, opens a done one again, deletes from the ⋯ menu and clears done', () => {
    const onChange = vi.fn();
    const all = elements(onChange);
    const boxes = all.filter((element) => element.type === 'input');
    expect(boxes.map((box) => box.props.checked)).toEqual([false, false, true]);
    boxes[0]?.props.onChange?.({ target: { checked: true } });
    boxes[2]?.props.onChange?.({ target: { checked: false } });
    const menus = all.filter((element) => element.props.items);
    expect(menus.map((menu) => menu.props.label)).toEqual([
      'More actions for Compare the three laptops',
      'More actions for Plan the Istanbul weekend',
      'More actions for Find a gift for Layla',
    ]);
    expect(menus[1]?.props.items?.map((entry) => entry.label)).toEqual(['Delete']);
    menus[1]?.props.items?.[0]?.onSelect();
    const clear = all.find((element) => element.props.onClick && element.props.label === undefined);
    clear?.props.onClick?.();
    expect(onChange.mock.calls.map(([change]) => [change.kind, change.item?.id, change.status])).toEqual([
      ['status', 'i1', 'done'],
      ['status', 'i3', 'open'],
      ['delete', 'i2', undefined],
      ['clear', undefined, undefined],
    ]);
  });
});

describe('changing open work', () => {
  const path = '/api/assistants/a1/open-work';
  const failing = (error: Error) =>
    vi.fn(async () => {
      throw error;
    });

  it('sends each change to the server', async () => {
    const request = vi.fn(async () => undefined);
    const send = (change: OpenWorkChange) => changeOpenWork('a1', change, request as never);
    expect(await send({ kind: 'status', item: item({}), status: 'done' })).toEqual({ ok: true, line: null });
    await send({ kind: 'status', item: item({}), status: 'open' });
    await send({ kind: 'delete', item: item({}) });
    await send({ kind: 'clear' });
    expect(request.mock.calls).toEqual([
      ['PATCH', `${path}/i1`, { status: 'done' }],
      ['PATCH', `${path}/i1`, { status: 'open' }],
      ['DELETE', `${path}/i1`],
      ['DELETE', `${path}?status=done`],
    ]);
  });

  it('gives the server’s line when the list is full (409), none for a gone item (404), a plain line otherwise', async () => {
    const reopen: OpenWorkChange = { kind: 'status', item: item({ status: 'done' }), status: 'open' };
    const send = (error: Error) => changeOpenWork('a1', reopen, failing(error) as never);
    expect(await send(new ApiError('Open work is full.', 409))).toEqual({ ok: false, line: 'Open work is full.' });
    expect(await send(new ApiError('This item is no longer in open work', 404))).toEqual({ ok: false, line: null });
    expect(await send(new ApiError('Server error', 500))).toEqual({
      ok: false,
      line: 'Open work could not be changed. Try again.',
    });
  });

  it('reads the list again after every change: done, failed, full or gone', async () => {
    for (const request of [
      vi.fn(async () => undefined),
      failing(new ApiError('Server error', 500)),
      failing(new ApiError('Gone', 404)),
      failing(new ApiError('Open work is full.', 409)),
    ]) {
      const reread = vi.fn(async () => true);
      const result = await openWorkChanger('a1', request as never, reread)({ kind: 'delete', item: item({}) });
      expect(reread).toHaveBeenCalledOnce();
      expect(result?.readOk).toBe(true);
    }
  });

  it('does nothing with a second change while one runs', async () => {
    let answer = () => {};
    const request = vi.fn(
      () =>
        new Promise<undefined>((resolve) => {
          answer = () => resolve(undefined);
        }),
    );
    const reread = vi.fn(async () => true);
    const change = openWorkChanger('a1', request as never, reread);
    const first = change({ kind: 'delete', item: item({}) });
    expect(await change({ kind: 'clear' })).toBeNull();
    answer();
    expect(await first).toMatchObject({ ok: true, readOk: true });
    expect(request).toHaveBeenCalledOnce();
    expect(reread).toHaveBeenCalledOnce();
  });

  it('says when the list could not be read again', async () => {
    const change = openWorkChanger('a1', vi.fn(async () => undefined) as never, async () => false);
    expect(await change({ kind: 'clear' })).toMatchObject({ ok: true, readOk: false });
  });

  it('announces a confirmed change and moves focus to the next row of its group, else the previous, else a heading', () => {
    const [first, second, doneOne] = items as [OpenWorkItem, OpenWorkItem, OpenWorkItem];
    const ok = { ok: true, line: null };
    expect(outcomeOf(items, { kind: 'status', item: first, status: 'done' }, ok)).toEqual({
      failed: null,
      said: 'Marked done: Compare the three laptops',
      focus: ['#open-work-check-i2', '#open-work-open', '.page h1'],
    });
    expect(outcomeOf(items, { kind: 'delete', item: second }, ok)).toMatchObject({
      said: 'Deleted: Plan the Istanbul weekend',
      focus: ['#open-work-check-i1', '#open-work-open', '.page h1'],
    });
    expect(outcomeOf(items, { kind: 'status', item: doneOne, status: 'open' }, ok)).toMatchObject({
      said: 'Opened again: Find a gift for Layla',
      focus: ['#open-work-done button', '.page h1'],
    });
    expect(outcomeOf(items, { kind: 'clear' }, ok).said).toBe('Done items cleared');
    // When the list could not be read again, focus goes to Try again and nothing is announced, whether the change went
    // through or not.
    for (const sent of [ok, { ok: false, line: 'x' }])
      expect(
        outcomeOf(items, { kind: 'status', item: first, status: 'done' }, { ...sent, readOk: false }),
      ).toMatchObject({
        said: '',
        focus: ['#open-work-retry', '.page h1'],
      });
    // A failed change keeps focus on its own row and says nothing.
    expect(outcomeOf(items, { kind: 'delete', item: second }, { ok: false, line: 'x' })).toMatchObject({
      said: '',
      focus: ['#open-work-check-i2', '#open-work-open', '.page h1'],
    });
  });
});

describe('the chat lines of open work', () => {
  const call = (over: Partial<ToolCall>): ToolCall => ({
    id: 'c1',
    name: 'open_work_add',
    offset: 0,
    status: 'done',
    summary: 'Added to open work: Compare the three laptops',
    ...over,
  });
  const line = (value: ToolCall) =>
    renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          createElement(ChatAssistant.Provider, { value: 'a1' }, createElement(ToolLine, { call: value })),
        ),
      ),
    );

  it('shows an added item with ListPlus and a done one with ListChecks, each linking to Open work', () => {
    const added = line(call({}));
    expect(added).toContain('lucide-list-plus');
    expect(added).toContain('Added to open work: Compare the three laptops');
    expect(added).toContain('<a href="/settings/assistant/a1/open-work"');
    expect(added).toContain('>Open work</a>');
    const done = line(call({ name: 'open_work_update', summary: 'Done: Compare the three laptops' }));
    expect(done).toContain('lucide-list-checks');
    expect(done).toContain('Done: Compare the three laptops');
    expect(done).toContain('<a href="/settings/assistant/a1/open-work"');
  });

  it('says when a reminder for open work is due as people do, and what it is for', () => {
    const reminder = { assistantId: 'a1', id: 'r1', at: new Date().toISOString(), timeZone: 'UTC', item: 'Pay rent' };
    const set = call({ name: 'routine', summary: 'Reminder set for 2026-12-27 09:00 (UTC)', reminder });
    expect(line(set)).toMatch(/Reminder set for today at [^<]* · Open work: “Pay rent”/);
    expect(line({ ...set, reminder: { ...reminder, changed: true } })).toMatch(/Reminder changed to today at /);
    expect(line({ ...set, reminder: { assistantId: 'a1', id: 'r1' } })).toContain('2026-12-27 09:00 (UTC)');
  });

  it('lets the first letter set the direction of every tool’s line, so Arabic words follow the app’s', () => {
    const arabic = line(call({ summary: 'Added to open work: مقارنة الحواسيب الثلاثة لعمر' }));
    expect(arabic).toContain('<span dir="auto">Added to open work: مقارنة الحواسيب الثلاثة لعمر</span>');
    for (const [name, summary, query] of [
      ['web_search', 'Searched the web: مقارنة الحواسيب الثلاثة', 'مقارنة الحواسيب الثلاثة'],
      ['remember', 'Saved to memory: أحب القهوة العربية', undefined],
      ['routine', 'Reminder set for 2026-12-27 09:00 (Asia/Riyadh) · خذ الدواء', undefined],
    ] as const) {
      const drawn = line(call({ name, summary, ...(query && { query }) }));
      expect(drawn).toContain(`<span dir="auto">${summary}</span>`);
      expect(drawn).not.toContain('dir="rtl"');
    }
  });

  it('keeps the failed look, with no link, for a refused call', () => {
    const refused = line(call({ status: 'failed', summary: 'Open work is full, so nothing was added.' }));
    expect(refused).toContain('<li class="tool-line failed">');
    expect(refused).toContain('lucide-circle-alert');
    expect(refused).not.toContain('/open-work');
  });
});
