import type { ModelCatalog } from '@app/ai';
import { expect, it } from 'vitest';
import { publicModel, rangeOf } from './report';

it('says the range that holds a number', () => {
  expect([0, 1, 2, 5, 6, 100, 101, 5000].map((n) => rangeOf(n))).toEqual([
    '0',
    '1',
    '2-5',
    '2-5',
    '6-10',
    '51-100',
    '101+',
    '101+',
  ]);
  expect([2, 3, 40].map((n) => rangeOf(n, [2, 4, 32]))).toEqual(['0-2', '3-4', '33+']);
});

it('names only a model that the public list has', () => {
  const providers = new Map([
    ['a', 'openai'],
    ['b', 'openai-compatible'],
  ]);
  const catalog = {
    lists: (provider: string, id: string) => provider === 'openai' && id === 'gpt-6.3-astra',
  } as ModelCatalog;
  const name = (connectionId: string, model: string, list: ModelCatalog | null = catalog) =>
    publicModel({ connectionId, model }, providers, list);
  expect(name('a', 'gpt-6.3-astra')).toBe('openai/gpt-6.3-astra');
  expect(name('a', 'ft:gpt-6.3-astra:acme-corp:support:9x')).toBe('other');
  expect(name('b', 'gpt-6.3-astra')).toBe('other');
  expect(name('gone', 'gpt-6.3-astra')).toBe('other');
  expect(name('a', 'gpt-6.3-astra', null)).toBe('other');
});
