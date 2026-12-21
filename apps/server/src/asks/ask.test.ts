import { describe, expect, it } from 'vitest';
import { mentionOf } from './ask';

const team = [
  { id: '1', name: 'Travel', about: '' },
  { id: '2', name: 'Travel Plus', about: '' },
  { id: '3', name: 'Money', about: '' },
  { id: '4', name: 'Money', about: '' },
  { id: '5', name: 'سفر', about: '' },
];

describe('"@Name" at the start of a message', () => {
  it('finds the whole name in any case, the longest that fits, and takes the rest as the task', () => {
    expect(mentionOf('@Travel find a flight', team)).toEqual({ label: 'Travel', task: 'find a flight' });
    expect(mentionOf('  @travel plus, find a hotel', team)).toEqual({ label: 'Travel Plus', task: 'find a hotel' });
    expect(mentionOf('@Travel: what about trains?', team)).toEqual({ label: 'Travel', task: 'what about trains?' });
    expect(mentionOf('@Travel? Trains too', team)).toEqual({ label: 'Travel', task: 'Trains too' });
    expect(mentionOf('@Money (2) check March', team)).toEqual({ label: 'Money (2)', task: 'check March' });
    expect(mentionOf('@سفر، احجز لي فندقًا', team)).toEqual({ label: 'سفر', task: 'احجز لي فندقًا' });
  });

  it('leaves any other message to the main assistant', () => {
    expect(mentionOf('@Trav find a flight', team)).toBeNull();
    expect(mentionOf('@Travelling soon', team)).toBeNull();
    expect(mentionOf('@Travel', team)).toBeNull();
    expect(mentionOf('@Travel?', team)).toBeNull();
    expect(mentionOf('Ask @Travel for flights', team)).toBeNull();
    expect(mentionOf('@Travel find a flight', [])).toBeNull();
  });
});
