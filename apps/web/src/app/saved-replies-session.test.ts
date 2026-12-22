import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeAll, expect, it, vi } from 'vitest';
import { startI18n } from '../i18n';
import { SavedRepliesPage } from './saved-replies-page';
import { AppShell } from './shell';

let signedIn = 'first';
vi.mock('../hooks', () => ({
  useSession: () => ({ user: { id: signedIn }, pending: false }),
  useSetupStatus: () => ({ data: { state: 'finished' } }),
}));

beforeAll(() => {
  // The account menu reads the saved theme.
  vi.stubGlobal('localStorage', { getItem: () => null });
  return startI18n(['en']);
});

it('never renders cached saved replies for a new sign-in while the new account is loading or mismatched', () => {
  const client = new QueryClient();
  const me = { user: { id: 'first', name: 'Sam' }, spaces: [{ id: 'work', name: 'Work' }] };
  const render = () =>
    renderToStaticMarkup(
      h(
        QueryClientProvider,
        { client },
        h(
          MemoryRouter,
          { initialEntries: ['/s/work/saved-replies'] },
          h(
            Routes,
            null,
            h(
              Route,
              { element: h(AppShell) },
              h(Route, { path: '/s/:spaceId/saved-replies', element: h(SavedRepliesPage) }),
            ),
          ),
        ),
      ),
    ).replace(/<[^>]*>/g, '');
  // Prime the real query cache used by the frame and the reader, as on the previous visit.
  render();
  client.setQueriesData({ queryKey: ['me'] }, me);
  render();
  client.setQueriesData({ queryKey: ['saved-replies'] }, [
    {
      id: 'reply',
      messageId: 'm',
      assistantId: 'a',
      assistantName: 'Nora',
      kite: 'delta-sky',
      title: 'Private travel dates',
      text: 'Leave on Friday',
      sources: [],
      savedAt: '2026-12-18T12:00:00Z',
    },
  ]);
  expect(render()).toContain('Private travel dates');
  signedIn = 'second';
  expect(render()).not.toContain('Private travel dates');
  client.setQueriesData({ queryKey: ['me'] }, me);
  expect(render()).not.toContain('Private travel dates');
  expect(render()).not.toContain('Sam');
});
