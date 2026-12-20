import { HookFilterSchema } from '@app/contracts';
import { describe, expect, it } from 'vitest';
import { filterOrNull, matchesFilter } from './filter';

const filter = (input: unknown) => HookFilterSchema.parse(input);
const body = JSON.stringify({
  action: 'opened',
  number: 7,
  draft: false,
  data: { object: { status: 'Past_Due' } },
  labels: [{ name: 'bug' }, { name: 'urgent' }],
  tags: ['a', 'b'],
  sender: { login: 'bobby' },
  note: null,
});

describe('event filters', () => {
  it('lets every request through without a filter', () => {
    expect(matchesFilter(null, 'anything', false, null)).toBe(true);
    expect(filterOrNull(filter({}))).toBeNull();
  });

  it('needs one of the words, whatever their capitals', () => {
    expect(matchesFilter(filter({ words: ['invoice', 'URGENT'] }), body, false, null)).toBe(true);
    expect(matchesFilter(filter({ words: ['invoice'] }), body, false, null)).toBe(false);
    expect(matchesFilter(filter({ words: ['paid'] }), 'Invoice PAID', false, null)).toBe(true);
  });

  it('matches whole field values by dotted path, lists by any item, and needs every field', () => {
    const one = (path: string, values: string[]) =>
      matchesFilter(filter({ fields: [{ path, values }] }), body, false, null);
    expect(one('action', ['Opened', 'reopened'])).toBe(true);
    expect(one('data.object.status', ['past_due'])).toBe(true);
    expect(one('labels.0.name', ['bug'])).toBe(true);
    expect(one('labels.1.name', ['bug'])).toBe(false);
    expect(one('tags', ['b'])).toBe(true);
    expect(one('number', ['7'])).toBe(true);
    expect(one('draft', ['false'])).toBe(true);
    expect(one('sender.login', ['bob'])).toBe(false);
    expect(one('sender', ['bobby'])).toBe(false);
    expect(one('note', ['null'])).toBe(false);
    expect(one('missing.path', ['x'])).toBe(false);
    expect(one('constructor', ['x'])).toBe(false);
    const both = filter({
      fields: [
        { path: 'action', values: ['opened'] },
        { path: 'number', values: ['8'] },
      ],
    });
    expect(matchesFilter(both, body, false, null)).toBe(false);
    expect(matchesFilter(filter({ fields: [{ path: 'a', values: ['1'] }] }), 'a=1', false, null)).toBe(false);
  });

  it('applies GitHub events to GitHub requests only, together with the other parts', () => {
    const events = filter({ events: ['pull_request'], words: ['opened'] });
    expect(matchesFilter(events, body, true, 'pull_request')).toBe(true);
    expect(matchesFilter(events, body, true, 'push')).toBe(false);
    expect(matchesFilter(events, body, true, null)).toBe(false);
    expect(matchesFilter(events, body, false, null)).toBe(true);
    expect(matchesFilter(events, 'closed', true, 'pull_request')).toBe(false);
  });

  it('refuses paths, sizes and events it does not know', () => {
    expect(HookFilterSchema.safeParse({ fields: [{ path: 'a..b', values: ['x'] }] }).success).toBe(false);
    expect(HookFilterSchema.safeParse({ fields: [{ path: 'a', values: [] }] }).success).toBe(false);
    expect(HookFilterSchema.safeParse({ words: Array(21).fill('x') }).success).toBe(false);
    expect(HookFilterSchema.safeParse({ events: ['ping'] }).success).toBe(false);
  });
});
