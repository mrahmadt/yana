import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkServer, type Fetcher } from './connect';
import { addressFromInput, isYanaStatus } from './rules';
import { readSettings, writeSettings } from './settings';

describe('addressFromInput', () => {
  it('takes an address with or without its scheme', () => {
    expect(addressFromInput(' http://192.168.1.10:3000/setup?token=x ')).toBe('http://192.168.1.10:3000');
    expect(addressFromInput('192.168.1.10:3000')).toBe('http://192.168.1.10:3000');
    expect(addressFromInput('yana.local')).toBe('http://yana.local');
    expect(addressFromInput('https://home.example.com')).toBe('https://home.example.com');
  });
  it('refuses nothing, other schemes and nonsense', () => {
    expect(addressFromInput('   ')).toBeNull();
    expect(addressFromInput('ftp://192.168.1.10')).toBeNull();
    expect(addressFromInput('file:///etc/passwd')).toBeNull();
    expect(addressFromInput('http://')).toBeNull();
  });
});

describe('isYanaStatus', () => {
  it('knows the answer of a Yana server', () => {
    expect(isYanaStatus({ state: 'finished', serverName: 'Yana' })).toBe(true);
    expect(isYanaStatus({ state: 'needs-admin', serverName: 'Home' })).toBe(true);
  });
  it('refuses other answers', () => {
    expect(isYanaStatus(null)).toBe(false);
    expect(isYanaStatus('ok')).toBe(false);
    expect(isYanaStatus({ state: 'finished' })).toBe(false);
    expect(isYanaStatus({ status: 'ok', name: 'router' })).toBe(false);
  });
});

// A Fetcher that answers as the given server would, from the address it ends at after redirects.
function answering(body: unknown, endsAt = ''): Fetcher {
  return async (url) => ({ url: endsAt || url, body });
}

describe('checkServer', () => {
  const yana = { state: 'finished', serverName: 'Home' };

  it('accepts a Yana server and keeps its origin', async () => {
    let asked = '';
    const fetcher: Fetcher = async (url) => {
      asked = url;
      return answering(yana)(url);
    };
    expect(await checkServer('192.168.1.10:3000', fetcher)).toEqual({ ok: true, server: 'http://192.168.1.10:3000' });
    expect(asked).toBe('http://192.168.1.10:3000/api/setup/status');
  });
  it('takes the server from where redirects end', async () => {
    const fetcher = answering(yana, 'https://home.example.com/api/setup/status');
    expect(await checkServer('home.example.com', fetcher)).toEqual({ ok: true, server: 'https://home.example.com' });
  });
  it('says what is wrong', async () => {
    const failing: Fetcher = async () => {
      throw new Error('net::ERR_CONNECTION_REFUSED');
    };
    expect(await checkServer('not an address', answering(yana))).toEqual({ ok: false, problem: 'invalid' });
    expect(await checkServer('192.168.1.10', failing)).toEqual({ ok: false, problem: 'unreachable' });
    expect(await checkServer('192.168.1.1', answering(null))).toEqual({ ok: false, problem: 'not-yana' });
    // A redirect to something that is not a web address.
    expect(await checkServer('192.168.1.1', answering(yana, 'file:///x'))).toEqual({ ok: false, problem: 'not-yana' });
  });
});

describe('settings', () => {
  let folder = '';
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('remembers the server and the language, and starts empty without a file or with a broken one', () => {
    folder = mkdtempSync(join(tmpdir(), 'yana-desktop-'));
    const file = join(folder, 'Yana', 'settings.json');
    expect(readSettings(file)).toEqual({ server: null, language: null, window: null, remindAt: null });
    const place = { x: 10, y: 20, width: 1200, height: 800, maximized: true };
    writeSettings(file, { server: 'http://192.168.1.10:3000', language: 'ar', window: place, remindAt: null });
    expect(readSettings(file)).toEqual({
      server: 'http://192.168.1.10:3000',
      language: 'ar',
      window: place,
      remindAt: null,
    });
    writeFileSync(file, '{ broken');
    expect(readSettings(file)).toEqual({ server: null, language: null, window: null, remindAt: null });
    writeFileSync(file, JSON.stringify({ server: 'file:///etc', language: 'fr', window: { x: 'a' } }));
    expect(readSettings(file)).toEqual({ server: null, language: null, window: null, remindAt: null });
    // A file of before the window was remembered, and a bad window beside a good server.
    writeFileSync(file, JSON.stringify({ server: 'http://192.168.1.10:3000' }));
    expect(readSettings(file)).toEqual({
      server: 'http://192.168.1.10:3000',
      language: null,
      window: null,
      remindAt: null,
    });
    writeFileSync(file, JSON.stringify({ server: 'http://192.168.1.10:3000', window: { x: 1 } }));
    expect(readSettings(file)).toEqual({
      server: 'http://192.168.1.10:3000',
      language: null,
      window: null,
      remindAt: null,
    });
  });
});
