import type { CatalogPlugin, ManagedOverview, PluginView } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeAll, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { ManagedPage } from './managed-page';
import { PluginPage } from './plugin-page';

beforeAll(() => startI18n(['en']));

const listing = (id: string) => ({
  id,
  name: id,
  summary: `What ${id} does.`,
  category: 'Mail',
  publisher: 'Acme',
  tier: 'verified' as const,
  homepage: 'https://acme.example',
});
const server = (id: string): CatalogPlugin => ({
  ...listing(id),
  signIn: { kind: 'self' },
  server: { address: `https://${id}.example/mcp` },
});
const pack = (servers: number): CatalogPlugin => ({
  ...listing('pack'),
  github: { address: 'https://github.com/acme/tools', commit: 'a'.repeat(40), folder: '' },
  holds: { skills: 2, servers },
});
const can = [{ icon: 'search' as const, title: 'Finds letters', text: 'By name or date.' }];
const own = { id: 'own-1', kind: 'server', skills: [], server: { address: 'https://b.example/mcp', accounts: [] } };
const chatter = {
  ...listing('chatter'),
  tier: 'community',
  access: 'linked',
  image: 'i',
  version: '1.2.3',
  pairingWarning: { version: 1, message: { en: 'Not official.', ar: 'x', es: 'x' } },
  can,
};

function page(at: string, catalog: CatalogPlugin[], installations: object[] = []) {
  const client = new QueryClient();
  client.setQueryData(['plugins'], [own] as unknown as PluginView[]);
  client.setQueryData(['plugin-catalog'], { plugins: catalog });
  client.setQueryData(['plugin-catalog', 'managed'], {
    configured: true,
    catalog: [chatter],
    installations,
  } as unknown as ManagedOverview);
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/s/home/plugins/${at}`]}>
        <Routes>
          <Route element={<Outlet context={{ space: { id: 'home' } }} />}>
            <Route path="/s/:spaceId/plugins/managed/:pluginId" element={<ManagedPage />} />
            <Route path="/s/:spaceId/plugins/:pluginId" element={<PluginPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { html, more: [...html.matchAll(/plugin-line-name" href="[^"]+\/([^"]+)"/g)].map(([, id]) => id) };
}

it('says what a plugin can do, and offers others of its category that the person does not have', () => {
  const { html, more } = page('a', [{ ...server('a'), can }, server('b'), server('c'), server('d'), server('e')]);
  expect(html).toContain('Finds letters');
  expect(html).toContain('>Connect<');
  expect(html).toContain('When it asks you');
  expect(more).toEqual(['c', 'chatter', 'd']);
});

it('leaves out what it does not know, and when it asks for a plugin without tools', () => {
  const { html, more } = page('pack', [pack(0)]);
  expect(html).not.toContain('What your assistants can do with it');
  expect(html).not.toContain('When it asks you');
  expect(html).toContain('>Add<');
  expect(more).toEqual(['chatter']);
  expect(page('pack', [pack(1)]).html).toContain('When it asks you');
});

it('shows a plugin that runs on the server with its warning and Install, until it is installed', () => {
  const { html } = page('managed/chatter', []);
  for (const text of ['Not official.', 'Finds letters', '>Install<', '1.2.3']) expect(html).toContain(text);
  const row = { id: 'row-1', plugin: 'chatter', image: 'i', revision: 1, desired: 'running', state: 'running' };
  expect(page('a', [server('a')], [row]).more).toEqual([]);
  const installed = page('managed/chatter', [], [row]).html;
  expect(installed).not.toContain('plugin-info-card');
  expect(installed).toContain('Running');
});
