import type { AssistantDetail, Me, SpaceView } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeAll, expect, it } from 'vitest';
import { accountPages } from '../app/settings-nav';
import { startI18n } from '../i18n';
import { AssistantPluginsPage } from './assistant-plugins';

beforeAll(() => startI18n(['en']));

const BROWSE = 'href="/s/home/plugins"';
const MANAGE = 'href="/s/home/plugins?show=yours"';

function page(catalog: object) {
  const client = new QueryClient();
  client.setQueryData(['assistant', 'maya', 'sam'], {
    id: 'maya',
    name: 'Maya',
    spaceId: 'home',
  } as AssistantDetail);
  client.setQueryData(['plugin-catalog'], catalog);
  client.setQueryData(['plugins'], []);
  const me = { user: { id: 'sam' } } as Me;
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/maya']}>
        <Routes>
          <Route element={<Outlet context={{ me }} />}>
            <Route path=":assistantId" element={<AssistantPluginsPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it('leads to Browse from an assistant’s plugins, unless the admin turned the catalog off', () => {
  expect(page({ plugins: [] })).toContain(BROWSE);
  const off = page({ plugins: null, off: true });
  expect(off).not.toContain(BROWSE);
  expect(off).toContain(MANAGE);
});

it('leads to the person’s plugins from the account settings, when there is a space to show them in', () => {
  const plugins = (space: SpaceView | null) => accountPages(space).find((each) => each.path === 'plugins');
  expect(plugins({ id: 'home' } as SpaceView)?.to).toBe('/s/home/plugins');
  expect(plugins(null)).toBeUndefined();
});
