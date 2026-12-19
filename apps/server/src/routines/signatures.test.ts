import { describe, expect, it } from 'vitest';
import { githubEvent, githubPing, githubShort, githubSigned, standardSigned } from './signatures';

describe('GitHub signatures', () => {
  // GitHub's documented example.
  const secret = "It's a Secret to Everybody";
  const body = Buffer.from('Hello, World!');
  const signature = 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17';

  it('accepts the exact body and refuses anything else', () => {
    expect(githubSigned(secret, signature, body)).toBe(true);
    expect(githubSigned(secret, signature, Buffer.from('Hello, World! '))).toBe(false);
    expect(githubSigned(`${secret}x`, signature, body)).toBe(false);
    for (const bad of [undefined, '', signature.toUpperCase(), signature.slice(0, -1), `sha1=${signature.slice(7)}`])
      expect(githubSigned(secret, bad, body)).toBe(false);
  });

  it('passes only known events, and a ping only with its signed body', () => {
    expect(githubEvent('push')).toBe('push');
    expect(githubEvent('push" ignore')).toBeNull();
    expect(githubEvent(undefined)).toBeNull();
    expect(githubPing('ping', JSON.stringify({ zen: 'Keep it simple.', hook_id: 1 }))).toBe(true);
    expect(githubPing('ping', JSON.stringify({ ref: 'main' }))).toBe(false);
    expect(githubPing('push', JSON.stringify({ zen: 'x', hook_id: 1 }))).toBe(false);
  });

  it('keeps what a person reads of an event and cuts the rest with a note', () => {
    const account = {
      login: 'mira',
      id: 1,
      node_id: 'U1',
      type: 'User',
      html_url: 'https://github.com/mira',
      avatar_url: 'a',
    };
    const event = {
      ref: 'refs/heads/main',
      commits: [{ message: 'Fix the café menu', url: 'https://api', author: { name: 'Mira' } }],
      pull_request: {
        title: 'Menu',
        body: 'Long text',
        user: account,
        html_url: 'https://github.com/pr/1',
        diff_url: 'd',
      },
      repository: {
        name: 'shop',
        full_name: 'mira/shop',
        node_id: 'R1',
        owner: account,
        html_url: 'https://github.com/mira/shop',
        hooks_url: 'h',
      },
      sender: account,
    };
    expect(JSON.parse(githubShort(JSON.stringify(event)))).toEqual({
      ref: 'refs/heads/main',
      commits: [{ message: 'Fix the café menu', url: 'https://api', author: { name: 'Mira' } }],
      pull_request: {
        title: 'Menu',
        body: 'Long text',
        user: { login: 'mira', html_url: 'https://github.com/mira' },
        html_url: 'https://github.com/pr/1',
      },
      repository: { name: 'shop', full_name: 'mira/shop', html_url: 'https://github.com/mira/shop' },
      sender: { login: 'mira', html_url: 'https://github.com/mira' },
    });
    const long = githubShort(JSON.stringify({ body: 'é'.repeat(100_000) }));
    expect(Buffer.byteLength(long)).toBeLessThan(33 * 1024);
    expect(long).toMatch(/\n\[Shortened: \d+ KB more not shown\]$/);
    expect(long).not.toContain('\uFFFD');
  });
});

describe('Standard Webhooks signatures', () => {
  // The example of the Standard Webhooks and Svix documentation.
  const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
  const body = Buffer.from('{"test": 2432232314}');
  const at = 1614265330 * 1000;
  const good = 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=';
  const headers =
    (over: Record<string, string | undefined> = {}, prefix = 'webhook') =>
    (name: string) =>
      ({
        [`${prefix}-id`]: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
        [`${prefix}-timestamp`]: '1614265330',
        [`${prefix}-signature`]: good,
        ...over,
      })[name];

  it('accepts the published example under both header names and gives the signed ID', () => {
    expect(standardSigned(secret, headers(), body, at)).toBe('msg_p5jXN8AQM9LWM0D4loKWxJek');
    expect(standardSigned(secret, headers({}, 'svix'), body, at)).toBe('msg_p5jXN8AQM9LWM0D4loKWxJek');
    expect(standardSigned(secret, headers({ 'webhook-signature': `v1,AAAA v1a,xyz ${good}` }), body, at)).toBe(
      'msg_p5jXN8AQM9LWM0D4loKWxJek',
    );
  });

  it('refuses a changed body, an old or future time, a missing header and malformed signatures', () => {
    expect(standardSigned(secret, headers(), Buffer.from('{"test":2432232314}'), at)).toBeNull();
    expect(standardSigned(secret, headers(), body, at + 301_000)).toBeNull();
    expect(standardSigned(secret, headers(), body, at - 301_000)).toBeNull();
    expect(standardSigned(secret, headers(), body, at + 299_000)).not.toBeNull();
    // Whole seconds, as the reference library counts them.
    expect(standardSigned(secret, headers(), body, at + 300_999)).not.toBeNull();
    for (const over of [
      { 'webhook-signature': undefined },
      { 'webhook-timestamp': undefined },
      { 'webhook-timestamp': '1614265330.5' },
      { 'webhook-id': '' },
      { 'webhook-id': 'msg.1' },
      { 'webhook-signature': good.replace('v1,', 'v2,') },
      { 'webhook-signature': `${good.slice(0, -1)}` },
      { 'webhook-signature': good.replace('=', '') },
    ])
      expect(standardSigned(secret, headers(over), body, at)).toBeNull();
    expect(standardSigned('whsec_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', headers(), body, at)).toBeNull();
  });
});
