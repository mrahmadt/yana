import { describe, expect, it } from 'vitest';
import { commandDraft } from './commands';

describe('private chat commands', () => {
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
});
