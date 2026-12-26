import { expect, it } from 'vitest';
import { createCertificate, createKey, fingerprint } from '../../server/src/remote/certificate';
import { acceptsHome } from './home-direct';
import { readPin } from './rules';

const SERVER = 'https://home.example.com';
const HOME = 'https://192.168.1.10:3443';
const key = createKey();
const pin = readPin({ url: HOME, key: fingerprint(key) });
const asked = {
  page: `${SERVER}/s/1`,
  address: `${HOME}/api/direct/ping`,
  isMainFrame: false,
  certificate: createCertificate(key),
};
const accepts = (change: Partial<typeof asked>) => acceptsHome(pin, SERVER, { ...asked, ...change });

it("accepts the certificate of the server's key at its address, also a renewed one", () => {
  expect(accepts({})).toBe(true);
  expect(accepts({ certificate: createCertificate(key) })).toBe(true);
  const usual = readPin({ url: 'https://yana.local:443', key: fingerprint(key) });
  expect(acceptsHome(usual, SERVER, { ...asked, address: 'https://yana.local/api/direct/ping' })).toBe(true);
});

it('refuses another host, port, scheme or key', () => {
  for (const address of [
    'https://192.168.1.11:3443/',
    'https://192.168.1.10:3444/',
    'https://192.168.1.10/',
    'https://192.168.1.10:3443@example.com/',
    'wss://192.168.1.10:3443/',
    '',
  ])
    expect(accepts({ address })).toBe(false);
  expect(accepts({ certificate: createCertificate(createKey()) })).toBe(false);
  expect(accepts({ certificate: 'not a certificate' })).toBe(false);
});

it('refuses without a pin, and the earlier certificate once the pin is another', () => {
  expect(acceptsHome(null, SERVER, asked)).toBe(false);
  const next = createKey();
  const changed = readPin({ url: HOME, key: fingerprint(next) });
  expect(acceptsHome(changed, SERVER, asked)).toBe(false);
  expect(acceptsHome(changed, SERVER, { ...asked, certificate: createCertificate(next) })).toBe(true);
});

it("refuses for a page that the window opens, and for any page but the server's", () => {
  expect(accepts({ isMainFrame: true })).toBe(false);
  for (const page of ['https://example.com/', 'yana-app://connect/connect.html', `${HOME}/`, ''])
    expect(accepts({ page })).toBe(false);
});
