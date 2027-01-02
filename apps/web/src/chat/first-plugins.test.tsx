import type { AssistantView, CatalogPlugin, PluginView } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeAll, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { FirstPlugins } from './first-plugins';

beforeAll(() => startI18n(['en']));

const IDEAS = 'The ideas';
const days = {
  id: 'days',
  name: 'Days',
  summary: 'See your days.',
  category: 'Calendar',
  server: { address: 'https://mcp.days.example/mcp' },
} as CatalogPlugin;
const own = { id: 'own', server: { address: 'https://mcp.days.example/mcp' }, assistants: ['maya'] } as PluginView;

function page() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } },
  });
  client.setQueryData(['plugin-catalog'], { plugins: [days] });
  client.setQueryData(['plugins'], []);
  const render = () =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <FirstPlugins assistant={{ id: 'maya', name: 'Maya', spaceId: 's' } as AssistantView} away={false}>
            {IDEAS}
          </FirstPlugins>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  return { client, render };
}

it('offers the kinds that the catalog has plugins for, and marks the one that is added', () => {
  const { client, render } = page();
  expect(render().match(/class="starter"/g)).toHaveLength(1);
  expect(render()).toContain('See and plan your days');
  client.setQueryData(['plugins'], [{ ...own, assistants: ['another'] }]);
  expect(render()).toContain('See and plan your days');
  client.setQueryData(['plugins'], [own]);
  expect(render()).toMatch(/Days.? added/);
});

it('shows the ideas without a catalog, and when the plugins could not be read', async () => {
  const { client, render } = page();
  client.setQueryData(['plugin-catalog'], { plugins: null, off: true });
  expect(render()).toBe(IDEAS);
  client.setQueryData(['plugin-catalog'], { plugins: [days] });
  client.removeQueries({ queryKey: ['plugins'] });
  await client.prefetchQuery({
    queryKey: ['plugins'],
    queryFn: async () => {
      throw new Error('Offline');
    },
  });
  expect(render()).toBe(IDEAS);
});
