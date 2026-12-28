import type { SecurityNoticeView } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeAll, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { SecurityNotice, securityNotice } from './security-notice';

beforeAll(() => startI18n(['en']));

const page = (notice: SecurityNoticeView | null, path = '/s/1') => {
  const client = new QueryClient();
  client.setQueryData([...securityNotice, 'sam'], { notice });
  return renderToStaticMarkup(
    h(
      QueryClientProvider,
      { client },
      h(MemoryRouter, { initialEntries: [path] }, h(SecurityNotice, { userId: 'sam' })),
    ),
  );
};
const notice: SecurityNoticeView = {
  id: '1',
  fixedIn: '1.1.0',
  installed: '1.0.0',
  message: { en: 'See <a href="https://bad.example">this</a>', ar: 'حدّث', es: 'Actualiza' },
};

it('shows the message as plain text, with a way to Updates and no Close', () => {
  const html = page(notice);
  expect(html).toContain('role="alert"');
  expect(html).toContain('See &lt;a href');
  expect(html.match(/<a /g)).toHaveLength(1);
  expect(html).toContain('href="/settings/server/updates"');
  expect(html).toContain('This server has Yana 1.0.0. The problem is solved in Yana 1.1.0.');
  expect(html).toContain('Remind me tomorrow');
  expect(html).not.toContain('aria-label="Close"');
});

it('does not lead to Updates on that page, and is not there without a notice', () => {
  expect(page(notice, '/settings/server/updates')).not.toContain('<a ');
  expect(page(null)).toBe('');
});
