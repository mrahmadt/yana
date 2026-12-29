import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { showLanguage, startI18n } from '../i18n';
import * as bridge from '../phone/bridge';
import { PhonePage } from './phone-page';

beforeAll(() => startI18n(['en']));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const routines = [
  { id: 'a', name: 'Morning brief', assistant: 'Nora' },
  { id: 'b', name: 'Order lunch', assistant: 'Omar' },
  { id: 'c', name: 'Review inbox', assistant: 'Lina' },
];
const buttons = [
  { id: 'b', confirm: true },
  { id: 'a', confirm: false },
];

function page(status: string, link: string | null = null, platform = 'ios', userId = 'sam') {
  vi.stubGlobal('window', { location: { origin: 'https://example.test', protocol: 'https:' } });
  vi.spyOn(bridge, 'usePhone').mockReturnValue(
    platform === 'browser' ? undefined : ({ platform, version: '1', call: vi.fn() } as bridge.PhoneBridge),
  );
  const client = new QueryClient();
  client.setQueryData(['phone-watch', 'sam'], { status, link, buttons, routines });
  const me = { user: { id: userId }, ai: { companies: [] } };
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Routes>
          <Route element={<Outlet context={{ me }} />}>
            <Route index element={<PhonePage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it('explains separate access before connecting and requires a secure address', () => {
  const setup = page('available');
  expect(setup).toContain('Apple Watch');
  expect(setup).toContain('without your iPhone');
  expect(setup).toContain('>Connect<');
  const insecure = page('insecure');
  expect(insecure).toContain('HTTPS');
  expect(insecure).not.toContain('>Connect<');
});

it('offers removal even when the Watch is unavailable', () => {
  const connected = page('unsupported', 'active');
  expect(connected).toContain('>Disconnect<');
  expect(connected).toContain('14 days');
});

it('shows buttons in saved order with the assistant and confirmation choice, offering just the remaining routines', () => {
  const text = page('available', 'active');
  expect(text).toContain('Order lunch');
  expect(text.indexOf('Order lunch')).toBeLessThan(text.indexOf('Morning brief'));
  expect(text).toContain('<bdi>Omar</bdi>');
  expect(text).toContain('aria-checked="true"');
  expect(text).toContain('aria-checked="false"');
  expect(text).toContain('More actions for Morning brief');
  expect(text).toContain('<option value="c">');
  expect(text).not.toContain('<option value="b">');
});

it('keeps Watch settings out of browsers, Android and another person’s page', () => {
  for (const platform of ['browser', 'android'])
    expect(page('available', 'active', platform)).not.toContain('Apple Watch');
  expect(page('available', 'active', 'ios', 'someone-else')).not.toContain('Order lunch');
});

it('keeps assistant names separate from Arabic text', async () => {
  await showLanguage('ar');
  try {
    const text = page('available', 'active');
    expect(text).toContain('<bdi>Omar</bdi>');
    expect(text).toContain('تأكيد');
    expect(text).toContain('\u2068Review inbox\u2069');
  } finally {
    await showLanguage('en');
  }
});
