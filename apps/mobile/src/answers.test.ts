import { expect, it, vi } from 'vitest';

vi.mock('expo-notifications', () => ({}));
vi.mock('react-native', () => ({}));
vi.mock('./phone', () => ({}));

import { answerOf } from './answers';

it('sends what each button of a notification says', () => {
  expect(answerOf('reply', 'Yes')).toEqual({ kind: 'reply', body: { text: 'Yes' } });
  expect(answerOf('snooze_tomorrow')).toEqual({ kind: 'snooze', body: { choice: 'tomorrow' } });
  expect(answerOf('approval_deny', undefined, { approval: 'a1' })).toEqual({
    kind: 'approval',
    body: { approval: 'a1', decision: 'deny' },
  });
  expect(answerOf('expo.modules.notifications.actions.DEFAULT')).toBeNull();
});
