import type { PluginAccountGrants, PluginView } from '@app/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { AccountChoices, needsAccountChoice } from './account-access';
import { skillChanges } from './managed';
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

const installation = {
  ...plugin,
  server: { ...plugin.server, managed: true, accounts: [] },
  installation: {
    target: 'private-target',
    image: 'release',
    policy: {
      access: 'installation',
      companion: {
        github: { address: 'https://github.com/example/library', commit: 'a'.repeat(40), folder: '' },
        skills: { guide: 'required', brief: 'recommended', notes: 'optional' },
      },
    },
    selections: { one: ['notes'] },
  },
  skills: ['guide', 'brief', 'notes'].map((name) => ({
    id: name,
    name,
    description: `Use ${name}`,
    instructions: `Read ${name}`,
    files: [],
  })),
} satisfies PluginView;

it('compares reviewed instructions and roles independently of the companion pin', () => {
  const previous = installation.installation.policy;
  const companion = { ...previous.companion, github: { ...previous.companion.github, commit: 'b'.repeat(40) } };
  expect(skillChanges(installation, { policy: { ...previous, companion }, skills: installation.skills })).toEqual([]);
  const changes = skillChanges(installation, {
    policy: { ...previous, companion: { ...companion, skills: { guide: 'required', brief: 'optional' } } },
    skills: installation.skills.map((s) => (s.name === 'guide' ? { ...s, instructions: 'Changed' } : s)),
  });
  expect(changes).toEqual([
    { name: 'guide', before: 'required', after: 'required', instructions: true },
    { name: 'brief', before: 'recommended', after: 'optional', instructions: false },
    { name: 'notes', before: 'optional', after: undefined, instructions: false },
  ]);
});

it('requires explicit installation access even without skills or accounts', () => {
  expect(needsAccountChoice({ ...installation, skills: [] })).toBe(true);
  const html = renderToStaticMarkup(
    createElement(AccountChoices, {
      plugin: {
        ...installation,
        tools: [],
        skills: [],
        installation: { ...installation.installation, policy: { access: 'installation' } },
      },
      initial: {},
      busy: false,
      onSave: async () => {},
      onClose: () => {},
    }),
  );
  expect(html).toContain('Library');
  expect(html).toContain('Save access');
  expect(html).not.toMatch(/Tool permissions|checkbox|account|disabled/i);
});

it('offers recommendations on first assignment with every choice initially off', () => {
  const html = renderToStaticMarkup(
    createElement(AccountChoices, {
      plugin: installation,
      assistantId: 'two',
      initial: {},
      busy: false,
      onSave: async () => {},
      onClose: () => {},
    }),
  );
  expect(html).toContain('Recommended');
  expect(html).not.toContain('checked');
});

it('shows required instructions, saved skill choices and restrictions without prompting again', () => {
  const html = renderToStaticMarkup(
    createElement(AccountChoices, {
      plugin: { ...installation, assistants: ['one'] },
      assistantId: 'one',
      initial: { 'private-target': { a: 'block' } },
      busy: false,
      onSave: async () => {},
      onClose: () => {},
    }),
  );
  expect(html).toContain('Read guide');
  expect(html).not.toContain('Recommended');
  expect(html.match(/Optional/g)).toHaveLength(2);
  expect(html.match(/type="checkbox"/g)).toHaveLength(2);
  expect(html.match(/checked/g)).toHaveLength(1);
  expect(html).toContain('value="block" selected');
  expect(html).not.toMatch(/private-target|account/i);
});

it('requires a choice before granting any of several accounts', () => {
  const html = page({});
  expect(html.match(/type="checkbox"/g)).toHaveLength(2);
  expect(html).not.toContain('checked');
  expect(html).toMatch(/<button[^>]*disabled/);
});

it('only offers narrower permissions when the installation is unavailable', () => {
  const html = renderToStaticMarkup(
    createElement(AccountChoices, {
      plugin: {
        ...installation,
        assistants: ['one'],
        installation: { ...installation.installation, available: false, keyState: 'rejected' },
      },
      assistantId: 'one',
      initial: { 'private-target': { a: 'ask', b: 'block' } },
      busy: false,
      onSave: async () => {},
      onClose: () => {},
    }),
  );
  expect(html).toContain('rejected');
  expect(html).toContain('reduce');
  expect(html.match(/type="checkbox"[^>]*disabled/g)).toHaveLength(1);
  expect(html.match(/<option[^>]*disabled/g)).toHaveLength(3);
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
