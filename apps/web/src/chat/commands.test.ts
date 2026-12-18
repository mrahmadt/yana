import { describe, expect, it } from 'vitest';
import { commandDraft, messageMatch, usageTotal } from './commands';

describe('private chat commands', () => {
  it('counts cached input only once and distinguishes missing usage from an empty day', () => {
    expect(usageTotal({ input: 25678, output: 723, cacheRead: 1000, cacheWrite: 120 })).toBe(26401);
    expect(usageTotal({ input: 0, output: 0, cacheRead: null, cacheWrite: null })).toBe(0);
    expect(usageTotal({ input: null, output: 10, cacheRead: null, cacheWrite: null })).toBeNull();
    expect(usageTotal({ input: 72, output: null, cacheRead: 5, cacheWrite: null })).toBeNull();
  });

  it('reserves even incomplete, pasted and unknown commands without capturing ordinary prose', () => {
    expect(commandDraft('Explain /compact')).toBeNull();
    expect(commandDraft('First line\n/reset-messages')).toBeNull();
    expect(commandDraft('  /')?.options).toContain('help');
    expect(commandDraft('  /')?.command).toBeNull();
    expect(commandDraft(' /co')).toMatchObject({ options: ['compact'], command: null });
    for (const input of ['/hhh', '/compact now', '/reset-messages\nyes', '/help me', '/files/etc']) {
      expect(commandDraft(input)).toMatchObject({ options: [], command: null });
    }
  });

  it('requires an exact command and passes the original search text only to find', () => {
    expect(commandDraft('/COMPACT  ')?.command).toBe('compact');
    expect(commandDraft('/find  Hotel in /Porto  ')).toMatchObject({
      command: 'find',
      argument: 'Hotel in /Porto',
      options: [],
    });
    expect(commandDraft('/find  ')).toMatchObject({ command: 'find', argument: '', options: [] });
    expect(commandDraft('/fi')?.options).toEqual(['find', 'files']);
  });

  it('keeps the exact hit after a letter that expands when lowercased, including literal punctuation', () => {
    expect(messageMatch({ role: 'assistant', text: 'İzmir **Price?** Today.' }, 'price?')).toEqual({
      before: 'İzmir ',
      hit: 'Price?',
      after: ' Today.',
    });
  });

  it('preserves numbered filenames, line breaks and the original search when it includes markup', () => {
    const message = { role: 'assistant' as const, text: 'الملف الأول:\n1. `Work_A+B_Profile.md`\n2. Notes.txt' };
    expect(messageMatch(message, 'a+b')).toEqual({
      before: 'الملف الأول:\n1. Work_',
      hit: 'A+B',
      after: '_Profile.md\n2. Notes.txt',
    });
    expect(messageMatch(message, '`Work_A+B_Profile.md`').hit).toBe('`Work_A+B_Profile.md`');
    expect(messageMatch({ role: 'user', text: 'Use **this**' }, 'this')).toEqual({
      before: 'Use **',
      hit: 'this',
      after: '**',
    });
  });
});
