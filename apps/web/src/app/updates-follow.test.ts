import type { UpdatesView } from '@app/contracts';
import { expect, it } from 'vitest';
import { follow, isOpen, started } from './updates-follow';

const V = '1.1.0';
const ended = (result: 'updated' | 'back' | 'failed' | 'download') => ({ state: 'ended' as const, version: V, result });

it('follows an update that runs, also one that this page did not start', () => {
  expect(follow(null, { state: 'running', version: V })).toEqual({ following: V, reload: false });
});

it('waits while Yana is off and while the computer service does not tell', () => {
  expect(follow(V, { state: 'running', version: V }).following).toBe(V);
  expect(follow(V, { state: 'unknown' }).following).toBe(V);
  expect(follow(V, null).following).toBe(V);
});

it('stops at the end, and loads the new version once', () => {
  expect(follow(V, ended('updated'))).toEqual({ following: null, reload: true });
  expect(follow(null, ended('updated'))).toEqual({ following: null, reload: false });
  expect(follow(V, ended('back'))).toEqual({ following: null, reload: false });
  expect(follow(V, { state: 'stopped', version: V })).toEqual({ following: null, reload: false });
});

it('follows a second attempt, although the first one ended', () => {
  const view = started({ run: ended('download') } as UpdatesView, V);
  expect(follow(V, view?.run ?? null)).toEqual({ following: V, reload: false });
});

it('knows an update that waits for its own updater', () => {
  expect(isOpen({ state: 'stopped', version: V })).toBe(true);
  expect(isOpen(ended('failed'))).toBe(true);
  expect(isOpen(ended('back'))).toBe(false);
  expect(isOpen(null)).toBe(false);
});
