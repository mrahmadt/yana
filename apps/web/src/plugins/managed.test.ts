import type { ManagedInstallation } from '@app/contracts';
import { expect, it } from 'vitest';
import { managedActions, managedStatus } from './managed';

const row: ManagedInstallation = {
  id: '1',
  plugin: 'notes',
  image: 'old',
  revision: 2,
  desired: 'running',
  state: 'running',
  retryAt: null,
};
it('offers a replacement instead of retrying or resetting a withdrawn release', () => {
  const failed = { ...row, state: 'attention' as const };
  expect(managedActions(failed, 'new')).toEqual(['upgrade', 'remove']);
  expect(managedActions(failed, 'old')).toEqual(['retry', 'reset', 'remove']);
  expect(managedActions(failed, undefined)).toEqual(['remove']);
});
it('can pause or remove a delisted plugin but cannot reinstall or resume it', () => {
  expect(managedActions(row, undefined)).toEqual(['pause', 'remove']);
  const paused = { ...row, state: 'paused' as const, desired: 'paused' as const };
  expect(managedActions(paused, undefined)).toEqual(['remove']);
  expect(managedActions(paused, 'old')).toEqual(['enable', 'remove']);
  expect(managedActions(paused, 'new')).toEqual(['upgrade', 'remove']);
});
it('waits for removal before offering reinstall or permanent deletion', () => {
  const removing = { ...row, desired: 'retain' as const, state: 'pending' as const };
  expect(managedStatus(removing)).toBe('removing');
  expect(managedActions(removing, 'old')).toEqual([]);
  expect(managedActions({ ...removing, state: 'retained' }, 'old')).toEqual(['reinstall', 'erase']);
  expect(managedActions({ ...removing, desired: 'delete', state: 'failed' }, 'old')).toEqual([]);
});
it('shows pending stops and never offers a blocked image for retry', () => {
  expect(managedStatus({ ...row, state: 'pending', desired: 'paused' })).toBe('pausing');
  expect(managedActions({ ...row, state: 'blocked' }, 'old')).toEqual(['remove']);
  expect(managedActions({ ...row, state: 'blocked' }, 'new')).toEqual(['upgrade', 'remove']);
});
