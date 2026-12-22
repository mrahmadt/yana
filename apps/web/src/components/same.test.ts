import { expect, it } from 'vitest';
import { same } from './same';

it('compares forms by their values, whatever the order of the fields', () => {
  const model = { connectionId: 'c1', model: 'haiku', effort: null };
  expect(same({ model }, { model: { model: 'haiku', connectionId: 'c1' } })).toBe(true);
  expect(same({ model }, { model: { ...model, effort: 'high' } })).toBe(false);
  expect(same({ model }, { model: null })).toBe(false);
  expect(same({ keys: {} }, { keys: { brave: 'x' } })).toBe(false);
  expect(same(null, undefined)).toBe(true);
  expect(same('', null)).toBe(false);
});
