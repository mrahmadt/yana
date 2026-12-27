import type { PluginAccountGrants, PluginView } from '@app/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { AccountChoices, needsAccountChoice } from './account-access';
import { brokenAccount } from './parts';

beforeAll(() => startI18n(['en']));

const account = { id: 'work', label: 'Work', needsSignIn: true, hasKey: true, signIn: false };
const plugin = {
  id: 'one',
  kind: 'server',
  name: 'Library',
  source: '',
  commit: null,
  skills: [],
  assistants: [],
  createdAt: '',
  updatedAt: '',
  server: {
    address: '',
    serverName: '',
    lastError: null,
    lastErrorAt: null,
    accounts: [account, { ...account, id: 'home', label: 'Home', needsSignIn: false }],
  },
  tools: [
    { id: 'a', name: 'read', description: '', readOnly: true, rules: { work: 'allow' } },
    { id: 'b', name: 'write', description: '', readOnly: false, rules: { work: 'ask' } },
    { id: 'c', name: 'erase', description: '', readOnly: false, rules: { work: 'block' } },
  ],
} satisfies PluginView;

const page = (initial: PluginAccountGrants) =>
  renderToStaticMarkup(
    createElement(AccountChoices, { plugin, initial, busy: false, onSave: async () => {}, onClose: () => {} }),
  );

it('shows a broken account only to the owner and assistants that can use it', () => {
  const assigned = { ...plugin, accountGrants: { one: { home: {} }, two: { work: {} } } };
  expect(brokenAccount(assigned)).toBe(account);
  expect(brokenAccount(assigned, 'one')).toBeUndefined();
  expect(brokenAccount(assigned, 'two')).toBe(account);
  expect(brokenAccount(assigned, 'three')).toBeUndefined();
});

it('keeps the direct assignment flow for skills and single accounts', () => {
  expect(needsAccountChoice(plugin)).toBe(true);
  expect(needsAccountChoice({ ...plugin, server: undefined })).toBe(false);
  expect(needsAccountChoice({ ...plugin, server: { ...plugin.server, accounts: [account] } })).toBe(false);
});

it('requires a choice before granting any of several accounts', () => {
  const html = page({});
  expect(html.match(/type="checkbox"/g)).toHaveLength(2);
  expect(html).not.toContain('checked');
  expect(html).toMatch(/<button[^>]*disabled/);
});

it('opens the tool permissions directly for one account', () => {
  const html = renderToStaticMarkup(
    createElement(AccountChoices, {
      plugin: { ...plugin, server: { ...plugin.server, accounts: [account] } },
      initial: { work: {} },
      busy: false,
      onSave: async () => {},
      onClose: () => {},
    }),
  );
  expect(html).not.toContain('type="checkbox"');
  expect(html).toContain('aria-expanded="true"');
  expect(html).toContain('Ask me each time');
});

it('shows only selected accounts’ permissions and offers stricter rules', () => {
  const html = page({ work: { b: 'block' } });
  expect(html.match(/checked/g)).toHaveLength(1);
  expect(html.match(/value="ask"/g)).toHaveLength(2);
  expect(html.match(/value="block"/g)).toHaveLength(2);
  expect(html).toContain('value="block" selected');
  expect(html).not.toContain('value="allow"');
});
