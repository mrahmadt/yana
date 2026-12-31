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

it('shows Off in Settings while nothing is saved, without the fields of an engine', () => {
  const html = page(null, true);
  expect(html).toContain(OFF);
  expect(html).toContain('<option value="" selected="">Off</option>');
  expect(html).not.toContain('Backup engine');
  expect(html).not.toContain('Test search');
});

it('offers the default engines in setup, where the step is put off instead', () => {
  const html = page(null, false);
  expect(html).not.toContain(OFF);
  expect(html).not.toContain('>Off<');
  expect(html).toMatch(/<option value="keenable" selected="">Keenable<\/option>/);
});

it('says nothing about it once web search is saved', () => {
  expect(page(saved, true)).not.toContain(OFF);
});
