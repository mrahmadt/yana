import { expect, it } from 'vitest';
import { fileName, readFile, readMessage } from './messages';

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
