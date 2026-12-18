import { describe, expect, it } from 'vitest';
import { ReminderInputSchema } from './index';

const draft = { message: '  Call\nNora  ', date: '2032-02-29', time: '09:00' };

describe('one-time reminder', () => {
  it('preserves the words to deliver and treats a blank name as absent', () => {
    expect(ReminderInputSchema.parse({ ...draft, name: '   ' })).toEqual({ ...draft, name: null });
    expect(ReminderInputSchema.parse(draft).message).toBe('  Call\nNora  ');
  });

  it.each([{ message: ' \n ' }, { date: '2032-02-30' }, { time: '24:00' }, { time: '09:00:01' }])(
    'rejects invalid local reminder data %o',
    (change) => {
      expect(ReminderInputSchema.safeParse({ ...draft, ...change }).success).toBe(false);
    },
  );
});
