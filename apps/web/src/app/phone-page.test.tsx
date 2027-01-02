import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { showLanguage, startI18n } from '../i18n';
import * as bridge from '../phone/bridge';
import { PhonePage } from './phone-page';

// The code as its text.
vi.mock('qrcode.react', () => ({ QRCodeSVG: ({ value }: { value: string }) => <output>{value}</output> }));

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

function page(
  status: string,
  link: string | null = null,
  platform = 'ios',
  userId = 'sam',
  choices = { buttons, routines },
  address: string | null = null,
) {
  vi.stubGlobal('window', { location: { origin: 'http://192.168.1.10:3000' } });
  vi.spyOn(bridge, 'usePhone').mockReturnValue(
    platform === 'browser' ? undefined : ({ platform, version: '1', call: vi.fn() } as bridge.PhoneBridge),
  );
  const client = new QueryClient();
  client.setQueryData(['phone-watch', 'sam'], { status, link, ...choices });
  client.setQueryData(['phone-link'], {
    id: 'link',
    code: 'code',
    address,
    downloadUrl: 'https://example.com/download',
  });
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
  expect(setup).toContain('until you disconnect');
  expect(setup).not.toContain('Ask before running');
  expect(setup).toContain('>Connect<');
  const insecure = page('insecure');
  expect(insecure).toContain('HTTPS');
  expect(insecure).not.toContain('>Connect<');
});

it('offers removal even when the Watch is unavailable', () => {
  const connected = page('unsupported', 'active');
  expect(connected).toContain('>Disconnect Apple Watch<');
  expect(connected).toContain('Access enabled');
  expect(connected).not.toContain('14 days');
  expect(connected).not.toContain('unlocked');
});

it('shows how to add the first routine or create one when there are none', () => {
  const available = page('available', 'active', 'ios', 'sam', { buttons: [], routines });
  expect(available).toContain('Add a routine to run it from your Watch.');
  expect(available).toContain('Add</button>');
  const empty = page('available', 'active', 'ios', 'sam', { buttons: [], routines: [] });
  expect(empty).toContain('Create a routine with an assistant');
  expect(empty).not.toContain('Add</button>');
});

it('shows buttons in saved order with the assistant and confirmation choice, offering just the remaining routines', () => {
  const text = page('available', 'active');
  expect(text).toContain('Order lunch');
  expect(text.indexOf('Order lunch')).toBeLessThan(text.indexOf('Morning brief'));
  expect(text).toContain('<bdi>Omar</bdi>');
  expect(text).toContain('aria-checked="true"');
  expect(text).toContain('aria-checked="false"');
  expect(text).toContain('More actions for Morning brief');
  expect(text).toContain('>Routines<');
  expect(text).toContain('Add</button>');
  expect(text.indexOf('Morning brief')).toBeLessThan(text.indexOf('What your Watch can do'));
  expect(text.indexOf('What your Watch can do')).toBeLessThan(text.indexOf('>Disconnect Apple Watch<'));
  expect(text).toContain('aria-expanded="false"');
  expect(text).toContain('Sign out of other devices');
  expect(text).not.toContain('Review inbox');
});

it('offers the app to download in a browser, not in the app', () => {
  expect(page('available', null, 'browser')).toContain('href="https://example.com/download"');
  expect(page('available', null, 'android')).not.toContain('Get the app');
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
    expect(text).toContain('إضافة');
  } finally {
    await showLanguage('en');
  }
});

it('connects a phone at the remote address, and at this page’s own address without one', () => {
  const connect = (address: string | null) => page('unsupported', null, 'browser', 'sam', undefined, address);
  const remote = connect('https://yana.example.com');
  expect(remote).toContain('<output>https://yana.example.com/connect-phone#code</output>');
  expect(remote).toContain('<bdi dir="ltr">https://yana.example.com</bdi>');
  expect(remote).not.toContain('192.168.1.10');
  expect(remote).not.toContain('home network');
  const local = connect(null);
  expect(local).toContain('<output>http://192.168.1.10:3000/connect-phone#code</output>');
  expect(local).toContain('<bdi dir="ltr">http://192.168.1.10:3000</bdi>');
  expect(local).toContain('home network');
});
