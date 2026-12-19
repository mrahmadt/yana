import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { startI18n } from '../i18n';
import { AboutYouPage } from './settings-pages';
import { AppShell } from './shell';

let signedIn: string;
vi.mock('../hooks', () => ({
  useSession: () => ({ user: { id: signedIn }, pending: false }),
  useSetupStatus: () => ({ data: { state: 'finished' } }),
}));

beforeAll(() => startI18n(['en']));
afterEach(() => vi.unstubAllGlobals());

it.each(['cached', 'in flight'])('keeps the previous account’s notes private when the read is %s', async (state) => {
  vi.stubGlobal('localStorage', { getItem: () => null });
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  const client = new QueryClient();
  const path = '/settings/account/about-you';
  const render = (id: string) => {
    signedIn = id;
    client.setQueryData(['me', id], { user: { id, name: id }, spaces: [] });
    return renderToStaticMarkup(
      h(
        QueryClientProvider,
        { client },
        h(
          MemoryRouter,
          { initialEntries: [path] },
          h(Routes, null, h(Route, { element: h(AppShell) }, h(Route, { path, element: h(AboutYouPage) }))),
        ),
      ),
    );
  };

  render('first');
  const first = client.getQueryCache().find({ queryKey: ['about-you'], exact: false });
  if (!first) throw new Error('The notes page did not request its data');
  const notes = Promise.withResolvers<{ aboutYou: string }>();
  const read = client.fetchQuery({ queryKey: first.queryKey, queryFn: () => notes.promise });
  if (state === 'in flight') expect(render('second')).not.toContain('<textarea');
  notes.resolve({ aboutYou: 'First private note' });
  await read;
  if (state === 'cached') expect(render('first')).toContain('First private note');

  // The new profile is ready, but its own notes have not arrived yet.
  const loading = render('second');
  expect(loading).not.toContain('First private note');
  expect(loading).not.toContain('<textarea');
  client.setQueriesData(
    { queryKey: ['about-you'], predicate: (query) => query !== first },
    { aboutYou: 'Second note' },
  );
  expect(render('second')).toContain('Second note');
  expect(render('first')).toContain('First private note');
});
