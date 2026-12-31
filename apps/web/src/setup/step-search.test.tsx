import type { SearchSettingsView } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeAll, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { SearchStep } from './step-search';

beforeAll(() => startI18n(['en']));

const engines = [
  { id: 'keenable', label: 'Keenable', needsKey: false, needsUrl: false },
  { id: 'parallel', label: 'Parallel', needsKey: false, needsUrl: false },
];
const saved = { engine: 'parallel', backupEngine: null, searxngUrl: null, useModelSearch: false, savedKeys: [] };
const OFF = 'Web search is off. Choose a search engine and save to turn it on.';

function page(settings: SearchSettingsView['settings'], inSettings: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['settings', 'search'], { engines, settings });
  // The save bar of a settings page asks before the page is left, which needs this kind of router.
  const router = createMemoryRouter([{ path: '/', element: <SearchStep inSettings={inSettings} onNext={() => {}} /> }]);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

it('says in Settings that web search is off while nothing is saved, though the form shows the default engines', () => {
  const html = page(null, true);
  expect(html).toContain(OFF);
  expect(html).toMatch(/<option value="keenable" selected="">Keenable<\/option>/);
});

it('says nothing about it once web search is saved, or in setup, which explains it in its own words', () => {
  expect(page(saved, true)).not.toContain(OFF);
  expect(page(null, false)).not.toContain(OFF);
});
