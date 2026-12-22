import { expect, it } from 'vitest';
import { blockedReason, parseBlocked } from './blocked';

const at = (address: string) => [{ address, reason: 'It sends mail to others.' }];

it('blocks a server and what is under its address, and nothing beside it', () => {
  const blocks = (blocked: string, server: string) => blockedReason(at(blocked), { server }) !== undefined;
  expect(blocks('https://a.example/mcp', 'https://a.example/mcp')).toBe(true);
  expect(blocks('https://a.example/mcp', 'https://a.example/mcp/?x=1')).toBe(true);
  expect(blocks('https://a.example/', 'https://a.example/any/mcp')).toBe(true);
  expect(blocks('https://a.example/mcp', 'https://a.example/mcp2')).toBe(false);
  expect(blocks('https://a.example/mcp', 'https://b.a.example/mcp')).toBe(false);
});

it('blocks a folder on GitHub on any branch, with what holds it or is in it', () => {
  const blocks = (blocked: string, source: string) => blockedReason(at(blocked), { source }) !== undefined;
  const folder = 'https://github.com/acme/kit/tree/HEAD/mail';
  expect(blocks(folder, 'https://github.com/Acme/Kit/tree/main/mail')).toBe(true);
  expect(blocks(folder, 'https://github.com/acme/kit/tree/feature/x/mail/skills/send')).toBe(true);
  expect(blocks(folder, 'https://github.com/acme/kit')).toBe(true);
  expect(blocks(folder, 'https://github.com/acme/kit/tree/main')).toBe(true);
  expect(blocks(folder, 'https://github.com/acme/kit/tree/main/notes')).toBe(false);
  expect(blocks(folder, 'https://github.com/acme/other/tree/main/mail')).toBe(false);
  expect(blocks('https://github.com/acme/kit', 'https://github.com/acme/kit/tree/main/notes')).toBe(true);
});

it('reads the entries it can, and none when the file has no list', () => {
  const [good] = at('https://a.example/mcp');
  expect(parseBlocked({ blocked: [good, { address: 'x' }, { address: 'http://a.example', reason: 'x' }, 5] })).toEqual([
    good,
  ]);
  expect(parseBlocked({ plugins: [] })).toEqual([]);
});
