import { describe, expect, it } from 'vitest';
import { secretRefusal, wrongSteps } from './browser';
import { onSite } from './secret';

describe('a value of the vault', () => {
  it('is typed on the login’s sites and on hosts under them, never on a look-alike', () => {
    const sites = ['https://www.github.com', 'https://google.com/accounts', 'https://shop.example.com:8443'];
    for (const url of [
      'https://github.com/login',
      'https://www.github.com/session',
      'https://gist.github.com/',
      'https://accounts.google.com/v3/signin',
      'https://shop.example.com:8443/pay',
    ])
      expect(onSite(url, sites), url).toBe(true);
    for (const url of [
      'http://github.com/login',
      'https://github.com.evil.example/login',
      'https://evilgithub.com/login',
      'https://github-login.example.net/session',
      'https://example.com:8443/',
      'https://shop.example.com/pay',
      'https://com/',
      'about:blank',
      'not an address',
    ])
      expect(onSite(url, sites), url).toBe(false);
    expect(onSite('https://github.com/', ['nonsense'])).toBe(false);
    // A name without a dot is a device, never every site under it.
    expect(onSite('https://nas/login', ['https://nas'])).toBe(true);
    expect(onSite('https://accounts.google.com/', ['https://com'])).toBe(false);
    // A device without HTTPS: that host only.
    expect(onSite('http://nas.lan/login', ['http://nas.lan'])).toBe(true);
    for (const url of ['http://evil.nas.lan/', 'https://nas.lan/', 'http://nas.lan:8080/', 'http://192.168.1.1/'])
      expect(onSite(url, ['http://nas.lan']), url).toBe(false);
  });

  it('is a step only with a number, a value, its sites and its kind; a refusal never holds the value', () => {
    const step = { kind: 'secret', ref: 'e3', value: 'S3cret!pass', sites: ['https://github.com'], hidden: true };
    expect(wrongSteps([step])).toBeNull();
    for (const bad of [{ ref: 'x' }, { value: '' }, { sites: [] }, { sites: 'https://github.com' }, { hidden: 'yes' }])
      expect(wrongSteps([{ ...step, ...bad }])).toMatch(/Step 1/);
    for (const reason of ['https', 'site', 'focus', 'kind', 'locked', 'notKept', 'option', 'depth'] as const)
      expect(secretRefusal({ ok: false, reason, host: 'evil.example' }, step)).not.toContain('S3cret');
    expect(secretRefusal({ ok: false, reason: 'site', host: 'evil.example' }, step)).toContain(
      'This page is on evil.example, and the login is for github.com',
    );
    expect(secretRefusal({ ok: false, reason: 'site', host: 'nas' }, { ...step, sites: ['http://nas'] })).toContain(
      'the login is for http://nas,',
    );
  });
});
