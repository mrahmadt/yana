import { expect, it } from 'vitest';
import { fileName, readCode, readDownload, readFile, readMessage } from './messages';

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

it('a QR code gives the server, and the page that signs the phone in', () => {
  const code = 'a'.repeat(43);
  const open = `/connect-phone#${code}`;
  expect(readCode(`https://yana.home:8443${open}`)).toEqual({ server: 'https://yana.home:8443', open });
  expect(readCode('http://192.168.1.5:3000')).toEqual({ server: 'http://192.168.1.5:3000', open: null });
  expect(readCode(`https://yana.home/s/1#${code}`)).toEqual({ server: 'https://yana.home', open: null });
  expect(readCode('WIFI:S:home;;')).toBeNull();
});
