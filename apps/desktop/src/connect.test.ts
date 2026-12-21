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

// A fetch that answers as the given server would, from the address it ends at after redirects.
function answering(body: unknown, { status = 200, url = '' } = {}): Fetcher {
  return async (input) => {
    const response = new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    Object.defineProperty(response, 'url', { value: url || String(input) });
    return response;
  };
}

describe('checkServer', () => {
  const yana = { state: 'finished', serverName: 'Home' };

  it('accepts a Yana server and keeps its origin', async () => {
    let asked = '';
    const fetcher: Fetcher = async (input, init) => {
      asked = String(input);
      return answering(yana)(input, init);
    };
    expect(await checkServer('192.168.1.10:3000', fetcher)).toEqual({ ok: true, server: 'http://192.168.1.10:3000' });
    expect(asked).toBe('http://192.168.1.10:3000/api/setup/status');
  });
  it('takes the server from where redirects end', async () => {
    const fetcher = answering(yana, { url: 'https://home.example.com/api/setup/status' });
    expect(await checkServer('home.example.com', fetcher)).toEqual({ ok: true, server: 'https://home.example.com' });
  });
  it('says what is wrong', async () => {
    const failing: Fetcher = async () => {
      throw new TypeError('fetch failed');
    };
    expect(await checkServer('not an address', answering(yana))).toEqual({ ok: false, problem: 'invalid' });
    expect(await checkServer('192.168.1.10', failing)).toEqual({ ok: false, problem: 'unreachable' });
    expect(await checkServer('192.168.1.1', answering('<html>Router</html>'))).toEqual({
      ok: false,
      problem: 'not-yana',
    });
    expect(await checkServer('192.168.1.1', answering(yana, { status: 404 }))).toEqual({
      ok: false,
      problem: 'not-yana',
    });
  });
});

describe('settings', () => {
  let folder = '';
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('remembers the server, and starts empty without a file or with a broken one', () => {
    folder = mkdtempSync(join(tmpdir(), 'yana-desktop-'));
    const file = join(folder, 'Yana', 'settings.json');
    expect(readSettings(file)).toEqual({ server: null });
    writeSettings(file, { server: 'http://192.168.1.10:3000' });
    expect(readSettings(file)).toEqual({ server: 'http://192.168.1.10:3000' });
    writeFileSync(file, '{ broken');
    expect(readSettings(file)).toEqual({ server: null });
    writeFileSync(file, JSON.stringify({ server: 'file:///etc' }));
    expect(readSettings(file)).toEqual({ server: null });
  });
});
