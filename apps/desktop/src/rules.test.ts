import { describe, expect, it } from 'vitest';
import { allowPermission, linkTarget, noteOf, pageFile, serverOrigin } from './rules';

const ORIGIN = 'http://192.168.1.73:3000';

describe('serverOrigin', () => {
  it('takes the origin of a web address', () => {
    expect(serverOrigin('http://192.168.1.73:3000/chat/1?x=1')).toBe(ORIGIN);
    expect(serverOrigin('https://home.example.com')).toBe('https://home.example.com');
  });
  it('refuses anything else', () => {
    expect(serverOrigin('file:///etc/passwd')).toBeNull();
    expect(serverOrigin('192.168.1.73:3000')).toBeNull();
    expect(serverOrigin('')).toBeNull();
  });
});

describe('linkTarget', () => {
  it('keeps the server in Yana', () => {
    expect(linkTarget(`${ORIGIN}/api/files/f1/view`, ORIGIN)).toBe('yana');
  });
  it('sends other sites, mail and phone links outside', () => {
    expect(linkTarget('https://example.com', ORIGIN)).toBe('outside');
    expect(linkTarget('http://192.168.1.73:3001/', ORIGIN)).toBe('outside');
    expect(linkTarget('https://192.168.1.73:3000/', ORIGIN)).toBe('outside');
    expect(linkTarget('mailto:a@example.com', ORIGIN)).toBe('outside');
    expect(linkTarget('tel:+123', ORIGIN)).toBe('outside');
    expect(linkTarget('http://192.168.1.73:3000@evil.com/', ORIGIN)).toBe('outside');
  });
  it("keeps the server's own blobs in Yana", () => {
    expect(linkTarget(`blob:${ORIGIN}/x`, ORIGIN)).toBe('yana');
  });
  it('refuses files, other programs and nonsense', () => {
    expect(linkTarget('file:///Users/a/secret', ORIGIN)).toBe('refuse');
    expect(linkTarget('javascript:alert(1)', ORIGIN)).toBe('refuse');
    expect(linkTarget('smb://server/share', ORIGIN)).toBe('refuse');
    expect(linkTarget('about:blank', ORIGIN)).toBe('refuse');
    expect(linkTarget('not a url', ORIGIN)).toBe('refuse');
  });
});

describe('allowPermission', () => {
  it('gives the server the clipboard and full screen', () => {
    expect(allowPermission('clipboard-sanitized-write', `${ORIGIN}/chat`, ORIGIN)).toBe(true);
    expect(allowPermission('clipboard-read', ORIGIN, ORIGIN)).toBe(true);
    expect(allowPermission('fullscreen', ORIGIN, ORIGIN)).toBe(true);
    expect(allowPermission('fullscreen', `${ORIGIN}/`, ORIGIN)).toBe(true);
    expect(allowPermission('notifications', ORIGIN, ORIGIN)).toBe(false);
  });
  it('gives nothing else, and nothing to another origin', () => {
    expect(allowPermission('media', ORIGIN, ORIGIN)).toBe(false);
    expect(allowPermission('geolocation', ORIGIN, ORIGIN)).toBe(false);
    expect(allowPermission('clipboard-read', 'https://example.com', ORIGIN)).toBe(false);
    expect(allowPermission('clipboard-read', '', ORIGIN)).toBe(false);
    expect(allowPermission('clipboard-read', 'about:srcdoc', ORIGIN)).toBe(false);
    // An iframe must not start other programs' links.
    expect(allowPermission('openExternal', ORIGIN, ORIGIN)).toBe(false);
  });
});

describe('pageFile', () => {
  it("finds the files of the app's page", () => {
    expect(pageFile('connect', '/connect.html')).toBe('connect.html');
    expect(pageFile('connect', '/assets/connect-1.js')).toBe('assets/connect-1.js');
  });
  it('refuses other hosts, the folder itself and anything that leaves it', () => {
    expect(pageFile('other', '/connect.html')).toBeNull();
    expect(pageFile('connect', '/')).toBeNull();
    expect(pageFile('connect', '/..%2f..%2fetc/passwd')).toBeNull();
    expect(pageFile('connect', '/assets/..%5c..%5cx')).toBeNull();
    expect(pageFile('connect', '/C:%5cWindows')).toBeNull();
    expect(pageFile('connect', '/%E0%A4%A')).toBeNull();
  });
});

describe('noteOf', () => {
  it('takes a notification of the page, cut to size', () => {
    expect(noteOf({ title: 'Nora replied', body: 'Done.', tag: 'yana-1', silent: true })).toEqual({
      title: 'Nora replied',
      body: 'Done.',
      tag: 'yana-1',
      silent: true,
    });
    expect(noteOf({ title: 'x', body: 'b'.repeat(900), tag: 't', silent: 'yes' })).toEqual({
      title: 'x',
      body: 'b'.repeat(500),
      tag: 't',
      silent: false,
    });
  });
  it('takes a small PNG as the picture, and leaves out any other', () => {
    const note = { title: 'Nora replied', body: '', tag: 't', silent: true };
    const icon = 'data:image/png;base64,AAAA';
    expect(noteOf({ ...note, icon })).toEqual({ ...note, icon });
    for (const other of ['https://example.com/a.png', '/etc/a.png', 'data:image/svg+xml;base64,AAAA', 1])
      expect(noteOf({ ...note, icon: other })).toEqual(note);
    expect(noteOf({ ...note, icon: icon + 'A'.repeat(400_000) })).toEqual(note);
  });
  it('refuses anything else', () => {
    expect(noteOf(null)).toBeNull();
    expect(noteOf('Nora replied')).toBeNull();
    expect(noteOf({ title: ' ', body: '', tag: 't' })).toBeNull();
    expect(noteOf({ title: 'x', body: 1, tag: 't' })).toBeNull();
  });
});
