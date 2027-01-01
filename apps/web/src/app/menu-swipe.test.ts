import { expect, it } from 'vitest';
import { pageDepth, staysOpen, swipeOpensMenu } from './menu-swipe';

it.each([
  '/',
  '/s/1',
  '/s/1/a/2',
  '/s/1/a/2/routines',
  '/s/1/g/3',
  '/s/1/files',
  '/s/1/activity',
  '/s/1/plugins',
  '/settings/account/phone',
  '/settings/server/backups',
  '/settings/assistant/2/profile',
  '/settings/space/1/vault',
  '/settings/space/1/vault/payments',
])('opens the menu on %s', (path) => expect(swipeOpensMenu(path)).toBe(true));

it.each([
  '/settings',
  '/settings/space/1/vault/5',
  '/s/1/plugins/4',
  '/s/1/new-assistant',
  '/s/1/groups/new',
  '/s/1/g/3/files',
])('goes back on %s', (path) => expect(swipeOpensMenu(path)).toBe(false));

it('opens the menu on the saved replies, and goes back from one that is open', () => {
  expect(swipeOpensMenu('/s/1/saved-replies', '')).toBe(true);
  expect(swipeOpensMenu('/s/1/ideas')).toBe(true);
  expect(swipeOpensMenu('/s/1/saved-replies', '?reply=7')).toBe(false);
});

it('goes by a flick’s direction, and a slow swipe’s end', () => {
  expect(staysOpen(0.2, 0.8)).toBe(true);
  expect(staysOpen(0.8, -0.8)).toBe(false);
  expect(staysOpen(0.6, 0.1)).toBe(true);
  expect(staysOpen(0.4, 0)).toBe(false);
});

it('knows how deep a page is', () => {
  expect(pageDepth('/s/1/a/2')).toBe(0);
  expect(pageDepth('/s/1/a/2/routines')).toBe(0);
  expect(pageDepth('/s/1/plugins/4')).toBe(1);
  expect(pageDepth('/s/1/saved-replies', '?reply=7')).toBe(1);
  expect(pageDepth('/settings')).toBe(1);
  expect(pageDepth('/settings/account/phone')).toBe(2);
  expect(pageDepth('/settings/space/1/vault/5')).toBe(3);
});
