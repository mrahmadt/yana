import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { expect, it, vi } from 'vitest';
import { startI18n } from '../i18n';
import { RoutinesPage } from './routines-page';
import { AppShell } from './shell';

let signedIn = 'first';
// The avatar uses browser-only motion subscriptions. Keep the real settings and cache consumers.
vi.mock('../components/kite', () => ({ AssistantMark: () => null }));
vi.mock('../hooks', () => ({
  useSession: () => ({ user: { id: signedIn }, pending: false }),
  useSetupStatus: () => ({ data: { state: 'finished' } }),
}));

it('does not show the previous account’s cached assistant or reminders on an old settings URL', async ({
  onTestFinished,
}) => {
  vi.stubGlobal('localStorage', { getItem: () => null });
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  await startI18n(['en']);
  const client = new QueryClient();
  const url = '/settings/assistant/a/routines';
  const render = () =>
    renderToStaticMarkup(
      h(
        QueryClientProvider,
        { client },
        h(
          MemoryRouter,
          { initialEntries: [url] },
          h(
            Routes,
            null,
            h(
              Route,
              { element: h(AppShell) },
              h(Route, { path: '/settings/assistant/:assistantId/routines', element: h(RoutinesPage) }),
            ),
          ),
        ),
      ),
    );
  const me = (id: string) => ({ user: { id, name: id }, spaces: [{ id: 's', name: 'Work' }], memoryMode: 'off' });
  client.setQueryData(['me', 'first'], me('first'));
  render();
  client.setQueriesData(
    { queryKey: ['assistant'] },
    { id: 'a', name: 'Private assistant', kite: 'delta-sky', newest: null },
  );
  client.setQueriesData(
    { queryKey: ['routines'] },
    {
      timeZone: 'UTC',
      routines: [{ id: 'r', name: null, message: 'My appointment', date: '2099-05-01', time: '09:00', enabled: true }],
      atPlaces: [],
    },
  );
  expect(render()).toContain('My appointment');
  signedIn = 'second';
  client.setQueryData(['me', 'second'], me('second'));
  expect(render()).not.toContain('My appointment');
  expect(render()).not.toContain('Private assistant');
});
