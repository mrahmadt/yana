import { expect, it } from 'vitest';
import { fileName, readCode, readDownload, readFile, readIconActions, readMessage, widgetPath } from './messages';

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

it('opens only a page of Yana from a widget’s link', () => {
  expect(widgetPath('yana://open?path=%2Fs%2F1%2Fa%2F2')).toBe('/s/1/a/2');
  expect(widgetPath('yana://open?path=/s/1/g/2')).toBe('/s/1/g/2');
  for (const url of [
    null,
    'yana://expo-sharing',
    'yana://open?path=//evil.example',
    'yana://open?path=/s/../sign-in',
    'yana://open?path=/s/1/a/2?dictate',
    'yana://open?path=%E0%A4',
  ])
    expect(widgetPath(url)).toBeNull();
});
