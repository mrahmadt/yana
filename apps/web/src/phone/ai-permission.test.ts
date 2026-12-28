import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import { askAi, setAiAsk } from './ai-ask';
import { notAllowed } from './ai-permission';

afterEach(() => {
  setAiAsk(null);
  vi.unstubAllGlobals();
});

it('asks once, and again only for a company that is new', () => {
  expect(notAllowed({ companies: ['Anthropic'], allowed: [] })).toEqual(['Anthropic']);
  expect(notAllowed({ companies: ['Anthropic'], allowed: ['Anthropic', 'Google'] })).toEqual([]);
  expect(notAllowed({ companies: ['Anthropic', 'OpenAI'], allowed: ['Anthropic'] })).toEqual(['OpenAI']);
  expect(notAllowed({ companies: [], allowed: [] })).toEqual([]);
});

it('sends nothing to write with AI until the person allows it', async () => {
  const fetch = vi.fn(async () => Response.json({ text: 'ok' }));
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  const draft = () => api('POST', '/api/assistants/draft', { goal: 'Plan my week' });
  setAiAsk(async () => false);
  await expect(draft()).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  setAiAsk(async () => true);
  await draft();
  // A browser, or nothing left to ask.
  setAiAsk(null);
  expect(askAi()).toBeNull();
  await draft();
  expect(fetch).toHaveBeenCalledTimes(2);
});
