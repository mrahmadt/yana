import { expect, it } from 'vitest';
import { fileName, readCode, readDownload, readFile, readIconActions, readMessage, readPin } from './messages';

it('takes only messages that carry the key of the page', () => {
  const message = JSON.stringify({ key: 'k', id: 1, name: 'change-server', args: null });
  expect(readMessage(message, 'k')).toEqual({ id: 1, name: 'change-server', args: null });
  expect(readMessage(message, 'other')).toBeNull();
  expect(readMessage('{"name":"change-server"}', 'k')).toBeNull();
  expect(readMessage('not json', 'k')).toBeNull();
});

it('gives a download a name that stays in its folder', () => {
  expect(fileName('../../etc/passwd')).toBe('_.._etc_passwd');
  expect(fileName('Rechnung März.pdf')).toBe('Rechnung März.pdf');
  expect(fileName('')).toBe('file');
  expect(fileName(`${'a'.repeat(300)}.pdf`)).toHaveLength(120);
  expect(fileName(`${'a'.repeat(300)}.pdf`)).toMatch(/\.pdf$/);
  expect(readFile({ name: 'a.txt', type: 'text/plain' })).toBeNull();
});

it('takes a download only with a link of the server', () => {
  const link = 'aB-_'.repeat(8);
  expect(readDownload({ name: '../film.mp4', link })).toEqual({ name: '_film.mp4', link });
  expect(readDownload({ name: 'film.mp4', link: `${link}/../x` })).toBeNull();
  expect(readDownload({ link })).toBeNull();
});

it('offers on the icon only pages of a space', () => {
  const chat = { id: 'chat', title: 'Nora', path: '/s/1/a/2' };
  const dictate = { id: 'dictate', title: 'Speak', subtitle: 'Nora', path: '/s/1/a/2?dictate' };
  expect(readIconActions([chat, dictate, { ...chat, path: 'https://example.com' }, { ...chat, id: 'other' }])).toEqual([
    chat,
    dictate,
  ]);
  expect(readIconActions(null)).toEqual([]);
});

it('a QR code gives the server, and the page that signs the phone in', () => {
  const code = 'a'.repeat(43);
  const open = `/connect-phone#${code}`;
  expect(readCode(`https://yana.home:8443${open}`)).toEqual({ server: 'https://yana.home:8443', open });
  expect(readCode('http://192.168.1.5:3000')).toEqual({ server: 'http://192.168.1.5:3000', open: null });
  expect(readCode(`https://yana.home/s/1#${code}`)).toEqual({ server: 'https://yana.home', open: null });
  expect(readCode('WIFI:S:home;;')).toBeNull();
});

const KEY = 'ab'.repeat(32);

it('takes a certificate only for an address of a home network', () => {
  const pin = (host: string) => readPin({ url: `https://${host}:3443`, key: KEY });
  for (const host of ['192.168.1.10', '10.0.0.2', '172.16.0.1', '172.31.255.255', '169.254.7.7', 'yana.local'])
    expect(pin(host)).toEqual({ host, port: 3443, key: KEY });
  for (const host of ['8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.1.1', '169.253.1.1', '127.0.0.1', '010.0.0.1'])
    expect(pin(host)).toBeNull();
  for (const host of ['10.0.0', '10.0.0.256', '10.-1.0.0', '10.0.0.1.example.com', 'example.com', 'local', '.local'])
    expect(pin(host)).toBeNull();
});

it('takes a certificate only with a whole https address and key', () => {
  const url = 'https://192.168.1.10:3443';
  for (const wrong of [
    'http://192.168.1.10:3443',
    'https://192.168.1.10',
    `${url}/`,
    `${url}/api`,
    'https://192.168.1.10:99999',
  ])
    expect(readPin({ url: wrong, key: KEY })).toBeNull();
  for (const wrong of ['https://a@192.168.1.10:3443', `${url}\n`, 'https://192.168.1.10:0', `${url}@example.com`, 1])
    expect(readPin({ url: wrong, key: KEY })).toBeNull();
  for (const key of [KEY.toUpperCase(), KEY.slice(1), `${KEY}a`, `${KEY}\n`, undefined])
    expect(readPin({ url, key })).toBeNull();
  expect(readPin(null)).toBeNull();
  expect(readPin(url)).toBeNull();
});
