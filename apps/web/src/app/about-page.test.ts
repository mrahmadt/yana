import type { AboutView } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18next from 'i18next';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeAll, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { About } from './about-page';
import { SERVER_PAGES } from './settings-nav';

beforeAll(() => startI18n(['en', 'ar']));

const about: AboutView = {
  name: 'Family server',
  address: 'https://yana.example.com',
  version: '1.0.0',
  publishedAt: null,
  newer: null,
  upToDate: true,
  installedAt: '2027-01-12T10:00:00Z',
  system: { os: 'Linux', processor: 'ARM64' },
  database: 'PostgreSQL 18.1',
};
const page = (over: Partial<AboutView> = {}, repositoryPublic?: boolean) =>
  renderToStaticMarkup(
    h(
      QueryClientProvider,
      { client: new QueryClient() },
      h(MemoryRouter, null, h(About, { about: { ...about, ...over }, repositoryPublic })),
    ),
  );

it('is the last page of This server', () => {
  expect(SERVER_PAGES.at(-1)?.path).toBe('about');
});

it('shows the version, the state and the facts of the server', () => {
  const html = page();
  for (const words of ['Yana 1.0.0', 'Yana is up to date.', 'Family server', 'https://yana.example.com', 'January 12'])
    expect(html).toContain(words);
  expect(html).toContain('Linux, ARM64');
  expect(html).toContain('PostgreSQL 18.1');
  expect(html).not.toContain('published on');
  expect(page({ publishedAt: '2027-01-10T10:00:00Z' })).toContain('1.0.0, published on January 10, 2027');
});

it('leads to a new version', () => {
  const html = page({ newer: '1.1.0', upToDate: false });
  expect(html).toContain('Yana 1.1.0 is ready');
  expect(html).toContain('href="/settings/server/updates"');
  expect(html).not.toContain('up to date');
});

it('leads to the report of a problem', () => {
  expect(page()).toContain('href="/settings/server/about/report"');
});

it('leaves out a fact that is not known', () => {
  expect(page({ installedAt: null })).not.toContain('Installed on');
});

it('shows the links to GitHub, and hides them where the repository is not public', () => {
  const hidden = page({}, false);
  expect(hidden).not.toContain('github.com');
  expect(hidden).not.toContain('Help more people find Yana');
  for (const address of ['https://yana-assistants.com', 'https://yana-assistants.com/terms'])
    expect(hidden).toContain(`href="${address}"`);
  const shown = page();
  for (const words of ['Source code', 'What is new', 'Help more people find Yana']) expect(shown).toContain(words);
  // Right under the version, above This server.
  expect(shown.indexOf('Star on GitHub')).toBeGreaterThan(shown.indexOf('Yana 1.0.0'));
  expect(shown.indexOf('Star on GitHub')).toBeLessThan(shown.indexOf('Family server'));
  expect(shown).toContain('href="https://github.com/mrahmadt/yana/blob/main/LICENSE"');
  expect(hidden).not.toContain('Apache License');
});

it('leads to the documentation in the language of the person', async () => {
  expect(page()).toContain('href="https://docs.yana-assistants.com/"');
  await i18next.changeLanguage('ar');
  const arabic = page();
  await i18next.changeLanguage('en');
  expect(arabic).toContain('href="https://docs.yana-assistants.com/ar/"');
});
