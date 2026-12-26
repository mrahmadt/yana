import { expect, it } from 'vitest';
import { AWAY_MS, follow } from './lock';

const after = (...steps: [phase: string, at: number][]) =>
  steps.reduce((before, [phase, at]) => follow(before.left, phase, at), { left: null, lock: false } as ReturnType<
    typeof follow
  >);

it('asks again after a minute behind the others', () => {
  expect(after(['inactive', 0], ['background', 10], ['inactive', 10 + AWAY_MS], ['active', 10 + AWAY_MS]).lock).toBe(
    true,
  );
  expect(after(['background', 10], ['active', 9 + AWAY_MS]).lock).toBe(false);
});

it('does not ask after a question of the phone over the app, however long it stood there', () => {
  expect(after(['inactive', 0], ['active', 10 * AWAY_MS]).lock).toBe(false);
});

it('counts each time away by itself', () => {
  const back = after(['background', 0], ['active', AWAY_MS / 2]);
  expect(follow(follow(back.left, 'background', AWAY_MS).left, 'active', AWAY_MS * 1.5).lock).toBe(false);
});
