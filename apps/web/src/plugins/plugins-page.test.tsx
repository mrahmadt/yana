import type { CatalogPlugin, ManagedOverview, PluginView } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeAll, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { PluginsPage } from './plugins-page';

beforeAll(() => startI18n(['en']));

const entry = (id: string, category: string, kind: 'self' | 'none' = 'self'): CatalogPlugin => ({
  id,
  name: id,
  summary: `What ${id} does.`,
  category,
  publisher: 'Acme',
  tier: 'verified',
  homepage: 'https://acme.example',
  signIn: { kind },
  server: { address: `https://${id}.example/mcp` },
});
const catalog = [entry('letters', 'Mail'), entry('pages', 'Notes'), entry('sums', 'Facts', 'none')];
const own = {
  id: 'own-1',
  kind: 'server',
  name: 'My letters',
  source: '',
  skills: [],
  tools: [],
  assistants: [],
  server: { address: 'https://letters.example/mcp', accounts: [] },
} as unknown as PluginView;
const chatter = { id: 'chatter', name: 'chatter', summary: 'Sends words.', category: 'Mail', publisher: 'sam' };
const managed = (state?: string) =>
  ({
    configured: true,
    catalog: [{ ...chatter, tier: 'community', homepage: 'https://acme.example', image: 'i', version: '1.0.0' }],
    installations: state
      ? [{ id: 'row-1', plugin: 'chatter', image: 'i', revision: 1, desired: 'running', state }]
      : [],
  }) as unknown as ManagedOverview;

function page(search = '', { plugins = [own], file = { plugins: catalog } as object, state = '' } = {}) {
  const client = new QueryClient();
  client.setQueryData(['plugins'], plugins);
  client.setQueryData(['plugin-catalog'], file);
  client.setQueryData(['plugin-catalog', 'managed'], managed(state));
  client.setQueryData(['assistants', 'home'], []);
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/s/home/plugins${search}`]}>
        <Routes>
          <Route element={<Outlet context={{ space: { id: 'home' } }} />}>
            <Route path="/s/:spaceId/plugins" element={<PluginsPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {
    html,
    lines: [...html.matchAll(/plugin-line-name" href="\/s\/home\/plugins\/([^"]+)"/g)].map(([, to]) => to),
    chips: [...html.matchAll(/filter-chip-name">([^<]+)<\/bdi><span class="filter-chip-count">(\d+)/g)].map(
      ([, name, count]) => `${name} ${count}`,
    ),
  };
}

it('shows the person’s plugins first, and the rest of the catalog by category', () => {
  const { lines, chips } = page();
  expect(lines).toEqual(['own-1', 'sums', 'managed/chatter', 'pages']);
  expect(chips).toEqual(['All 4', 'Yours 1', 'No account needed 1', 'Facts 1', 'Mail 2', 'Notes 1']);
});

it('shows one category whole, with a plugin that the person has as added', () => {
  const { lines, html } = page('?show=in:Mail');
  expect(lines).toEqual(['managed/chatter', 'own-1']);
  expect(html).toContain('Added');
  expect(page('?show=free').lines).toEqual(['sums']);
  expect(page('?show=yours').lines).toEqual(['own-1']);
});

it('shows a plugin that runs on the server with the person’s once it is installed', () => {
  expect(page('', { state: 'running' }).lines).toEqual(['managed/chatter', 'own-1', 'sums', 'pages']);
  expect(page('?show=in:Mail', { state: 'running' }).html).not.toMatch(/aria-label="Add \W?chatter/);
  // Removed, with its data kept: it can be added again.
  expect(page('?show=in:Mail', { state: 'retained' }).html).toMatch(/aria-label="Add \W?chatter/);
});

it('shows only the person’s plugins, without a search, when the admin turned the catalog off', () => {
  const off = page('', { file: { plugins: null, off: true } });
  expect(off.lines).toEqual(['own-1']);
  expect(off.html).not.toContain('type="search"');
  // No column for the categories, which are not there.
  expect(off.html).not.toContain('plugin-columns');
  // An address that was kept from before.
  expect(page('?show=free', { file: { plugins: null, off: true } }).lines).toEqual(['own-1']);
  expect(page('', { plugins: [], file: { plugins: null, off: true } }).html).toContain('You have no plugin yet.');
});
