import type { ManagedInstallation, ManagedPolicy } from '@app/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { managedActions, managedStatus, sameCredentialBinding } from './managed';
import { ManagedAccounts } from './managed-accounts';
import { ManagedKey } from './managed-key';

beforeAll(() => startI18n(['en']));

it('keeps the same key when operations reorder, but clears it for new operations or another field', () => {
  const label = { en: 'Key', ar: 'مفتاح', es: 'Clave' };
  const policy = (tools: string[], id = 'key'): ManagedPolicy => ({
    access: 'installation',
    settings: { [id]: { scope: 'installation', header: 'X-Library-Key', label, help: label, tools } },
    headers: [{ name: 'X-Library-Key', description: 'Key', isSecret: true, isRequired: true, format: 'string' }],
  });
  const current = policy(['read', 'find']);
  expect(sameCredentialBinding(current, policy(['find', 'read']))).toBe(true);
  expect(sameCredentialBinding(current, policy(['find', 'write']))).toBe(false);
  expect(sameCredentialBinding(current, policy(['read', 'find'], 'other'))).toBe(false);
});

const row: ManagedInstallation = {
  id: '1',
  plugin: 'notes',
  image: 'old',
  revision: 2,
  desired: 'running',
  state: 'running',
  retryAt: null,
};
it('never offers pairing while the installation target is loading', () => {
  const render = (installation: ManagedInstallation) =>
    renderToStaticMarkup(
      createElement(ManagedAccounts, {
        row: installation,
        name: 'Notes',
        running: true,
        plugin: undefined,
        space: { id: '1', name: 'Home', photo: null, timeZone: null, mainAssistantId: null },
      }),
    );
  expect(render(row)).toContain('Connect account');
  expect(render({ ...row, policy: { access: 'installation' } })).not.toContain('Connect account');
});

it('shows only the declared key recipient and bindings, with removal available while paused', () => {
  const label = { en: 'Library key', ar: 'مفتاح المكتبة', es: 'Clave de la biblioteca' };
  const html = renderToStaticMarkup(
    createElement(ManagedKey, {
      name: 'Library',
      settings: { library: { scope: 'installation', header: 'X-Library-Key', tools: ['read'], label, help: label } },
      edit: {
        publisher: 'Example',
        row: { ...row, state: 'paused', desired: 'paused', keyState: 'rejected', credentialRevision: 3 },
        refresh: async () => {},
      },
    }),
  );
  expect(html).toContain('Library key');
  expect(html).toContain('read');
  expect(html).toContain('Replace key');
  expect(html).toContain('Remove key');
  expect(html).toContain('notice warning');
  expect(html).not.toMatch(/X-Library-Key|<input/);
});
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
