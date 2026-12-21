import { describe, expect, it } from 'vitest';
import { type CatalogPlugin, catalog } from './catalog';
import {
  addAccount,
  addOwn,
  allPlugins,
  assign,
  emptyLibrary,
  install,
  labelProblem,
  matches,
  needsComputer,
  removeAccount,
  removePlugin,
  renameAccount,
  setAccountUse,
  signInAgain,
  stateOf,
} from './library';

const plugin = (id: string): CatalogPlugin => {
  const found = catalog.plugins.find((item) => item.id === id);
  if (!found) throw new Error(`No sample plugin ${id}`);
  return found;
};
const gmail = plugin('gmail');
const account = (label: string, assistants: string[] = []) => ({ server: 'gmail', label, assistants });

describe('the sample catalog', () => {
  it('holds 16 plugins with different ids', () => {
    expect(catalog.plugins).toHaveLength(16);
    expect(new Set(catalog.plugins.map((item) => item.id)).size).toBe(16);
  });

  it('shows every sign-in kind and a plugin with no account', () => {
    const ways = catalog.plugins.flatMap((item) => item.servers.flatMap((server) => server.signIn));
    expect(new Set(ways.map((way) => (way.kind === 'oauth' ? `oauth-${way.client}` : way.kind)))).toEqual(
      new Set(['oauth-self', 'oauth-own', 'device', 'key']),
    );
    expect(plugin('weather').servers.every((server) => server.signIn.length === 0)).toBe(true);
  });
});

describe('installing and removing', () => {
  it('installs a plugin with no account and no assistant', () => {
    const library = install(emptyLibrary, 'gmail');
    expect(library.installed.gmail).toEqual({ accounts: [], assistants: {} });
  });

  it('keeps what is there when the plugin is installed again', () => {
    const once = addAccount(install(emptyLibrary, 'gmail'), 'gmail', account('Work'));
    expect(install(once, 'gmail')).toEqual(once);
  });

  it('removes a plugin with its accounts and its assistants', () => {
    const library = assign(addAccount(install(emptyLibrary, 'gmail'), 'gmail', account('Work')), 'gmail', 'nora', true);
    expect(removePlugin(library, 'gmail').installed).toEqual({});
  });

  it('adds a plugin of the person’s own as installed, and removing it forgets it', () => {
    const own = { ...plugin('meeting-notes'), id: 'own-1', tier: 'own' as const };
    const library = addOwn(emptyLibrary, own);
    expect(allPlugins(library).map((item) => item.id)).toContain('own-1');
    expect(library.installed['own-1']).toBeDefined();
    expect(allPlugins(removePlugin(library, 'own-1')).map((item) => item.id)).not.toContain('own-1');
  });
});

describe('accounts', () => {
  it('adds any number of accounts, each with the label the person typed', () => {
    let library = install(emptyLibrary, 'gmail');
    for (const label of ['Work', 'Personal', 'Family', 'Shop']) library = addAccount(library, 'gmail', account(label));
    expect(library.installed.gmail?.accounts.map((item) => item.label)).toEqual(['Work', 'Personal', 'Family', 'Shop']);
  });

  it('refuses an empty label and a label already used on the same server, whatever its letter case', () => {
    const installed = addAccount(install(emptyLibrary, 'gmail'), 'gmail', account('Work')).installed.gmail;
    expect(labelProblem(installed, 'gmail', '  ')).toBe('empty');
    expect(labelProblem(installed, 'gmail', ' work ')).toBe('taken');
    expect(labelProblem(installed, 'gmail', 'Personal')).toBeNull();
    expect(labelProblem(installed, 'another-server', 'Work')).toBeNull();
  });

  it('lets an account keep its own label when it is renamed', () => {
    const library = addAccount(install(emptyLibrary, 'gmail'), 'gmail', account('Work'));
    const id = library.installed.gmail?.accounts[0]?.id ?? '';
    expect(labelProblem(library.installed.gmail, 'gmail', 'work', id)).toBeNull();
    expect(renameAccount(library, 'gmail', id, ' Office ').installed.gmail?.accounts[0]?.label).toBe('Office');
  });

  it('gives a new account only to the assistants the person ticked', () => {
    const base = assign(assign(install(emptyLibrary, 'gmail'), 'gmail', 'nora', true), 'gmail', 'max', true);
    const library = addAccount(base, 'gmail', account('Work', ['nora']));
    const id = library.installed.gmail?.accounts[0]?.id;
    expect(library.installed.gmail?.assistants).toEqual({ nora: [id], max: [] });
  });

  it('removes an account from the assistants that used it', () => {
    const library = addAccount(
      assign(install(emptyLibrary, 'gmail'), 'gmail', 'nora', true),
      'gmail',
      account('Work', ['nora']),
    );
    const id = library.installed.gmail?.accounts[0]?.id ?? '';
    const after = removeAccount(library, 'gmail', id);
    expect(after.installed.gmail).toEqual({ accounts: [], assistants: { nora: [] } });
  });

  it('marks an account whose connection fails, with the error and its time, until the person signs in again', () => {
    const failed = addAccount(install(emptyLibrary, 'slack'), 'slack', {
      server: 'slack',
      label: 'Team',
      assistants: [],
      error: 'token_revoked',
      at: '2026-12-21T10:00:00.000Z',
    });
    const first = failed.installed.slack?.accounts[0];
    expect(first).toMatchObject({ state: 'problem', error: 'token_revoked', at: '2026-12-21T10:00:00.000Z' });
    const again = signInAgain(failed, 'slack', first?.id ?? '').installed.slack?.accounts[0];
    expect(again).toMatchObject({ state: 'connected' });
    expect(again?.error).toBeUndefined();
  });
});

describe('assigning to assistants', () => {
  it('gives an assistant the plugin with every account there is, and takes it away again', () => {
    const base = addAccount(
      addAccount(install(emptyLibrary, 'gmail'), 'gmail', account('Work')),
      'gmail',
      account('Personal'),
    );
    const ids = base.installed.gmail?.accounts.map((item) => item.id);
    const on = assign(base, 'gmail', 'nora', true);
    expect(on.installed.gmail?.assistants).toEqual({ nora: ids });
    expect(assign(on, 'gmail', 'nora', false).installed.gmail?.assistants).toEqual({});
  });

  it('turns one account off and on for one assistant without touching another assistant', () => {
    let library = addAccount(
      addAccount(install(emptyLibrary, 'gmail'), 'gmail', account('Work')),
      'gmail',
      account('Personal'),
    );
    const [work, personal] = library.installed.gmail?.accounts.map((item) => item.id) ?? [];
    library = assign(assign(library, 'gmail', 'nora', true), 'gmail', 'max', true);
    library = setAccountUse(library, 'gmail', 'nora', personal ?? '', false);
    expect(library.installed.gmail?.assistants).toEqual({ nora: [work], max: [work, personal] });
    library = setAccountUse(library, 'gmail', 'nora', personal ?? '', true);
    expect(library.installed.gmail?.assistants.nora).toEqual([work, personal]);
  });
});

describe('the state of an installed plugin', () => {
  const assigned = (id: string) => assign(install(emptyLibrary, id), id, 'nora', true);

  it('needs sign-in while a server that asks for an account has none', () => {
    expect(stateOf(gmail, assigned('gmail').installed.gmail)).toBe('needs-sign-in');
  });

  it('needs sign-in while one of several servers has no account', () => {
    const bundle = plugin('productivity');
    const library = addAccount(assigned('productivity'), 'productivity', {
      server: 'notion',
      label: 'Me',
      assistants: [],
    });
    expect(stateOf(bundle, library.installed.productivity)).toBe('needs-sign-in');
  });

  it('is not used while no assistant has it', () => {
    const library = addAccount(install(emptyLibrary, 'gmail'), 'gmail', account('Work'));
    expect(stateOf(gmail, library.installed.gmail)).toBe('unused');
  });

  it('is ready with an account and an assistant, and ready without an account when it needs none', () => {
    const library = addAccount(assigned('gmail'), 'gmail', account('Work', ['nora']));
    expect(stateOf(gmail, library.installed.gmail)).toBe('ready');
    expect(stateOf(plugin('weather'), assigned('weather').installed.weather)).toBe('ready');
  });

  it('shows a problem before anything else', () => {
    const library = addAccount(install(emptyLibrary, 'gmail'), 'gmail', {
      ...account('Work'),
      error: 'refused',
      at: 'now',
    });
    expect(stateOf(gmail, library.installed.gmail)).toBe('problem');
  });
});

describe('what a plugin needs and how it is found', () => {
  it('says which plugins have a part that runs in the assistant’s computer', () => {
    expect(needsComputer(plugin('icloud'))).toBe(true);
    expect(needsComputer(plugin('pdf-tools'))).toBe(true);
    expect(needsComputer(plugin('meeting-notes'))).toBe(false);
    expect(needsComputer(gmail)).toBe(false);
  });

  it('finds a plugin by a word of its name, its line or its category, in any letter case', () => {
    expect(matches(gmail, 'GMAIL', '')).toBe(true);
    expect(matches(gmail, 'draft', '')).toBe(true);
    expect(matches(gmail, 'calendar', '')).toBe(false);
    expect(matches(gmail, '', 'Mail')).toBe(true);
    expect(matches(gmail, '', 'Code')).toBe(false);
    expect(matches(gmail, 'gmail', 'Code')).toBe(false);
  });
});
