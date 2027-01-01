import { IDEA_PICTURES, type Idea, type IdeasPage } from '@app/contracts';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  aroundName,
  endOf,
  forgetIdeas,
  type IdeasRead,
  ideaState,
  linkAddress,
  linkPath,
  markSeen,
  newToTell,
  pictureUrl,
  refuseIdea,
  textParts,
} from './ideas';

const scope = { userId: 'mira', spaceId: 'home' };
const idea = (id: string, values: Partial<Idea> = {}): Idea => ({
  id,
  assistantId: 'nora',
  picture: 'passport',
  title: 'Renew your passport in time',
  text: 'Your passport ends in March. Nora can list the steps.',
  linked: { start: 0, end: 13, link: { kind: 'message', assistantId: 'nora', messageId: 'm1' } },
  action: 'List the steps',
  message: 'List the steps to renew my passport, and show me first.',
  fresh: true,
  createdAt: '2027-01-01T08:00:00Z',
  ...values,
});
// What the server answers to each request, and what it was asked.
const server = (answer: (path: string) => Response) => {
  const asked: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    asked.push({ method: init.method ?? 'GET', path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return answer(path);
  });
  return asked;
};
afterEach(() => vi.unstubAllGlobals());

describe('the Ideas page', () => {
  it('has a picture for every name, and the light bulb for a name it does not know', () => {
    for (const name of IDEA_PICTURES) expect(pictureUrl(name), name).toMatch(/\.png/);
    expect(new Set(IDEA_PICTURES.map(pictureUrl)).size).toBe(IDEA_PICTURES.length);
    expect(pictureUrl('unicorn' as never)).toBe(pictureUrl('idea'));
  });

  it('cuts the two sentences at the words that name the source', () => {
    expect(textParts(idea('a'))).toEqual({
      before: '',
      linked: 'Your passport',
      after: ' ends in March. Nora can list the steps.',
    });
    const text = 'Nora saw Lease.pdf today.';
    expect(textParts({ text, linked: { start: 9, end: 18, link: { kind: 'file', fileId: 'f' } } })).toEqual({
      before: 'Nora saw ',
      linked: 'Lease.pdf',
      after: ' today.',
    });
    // Without a link, or with one that does not fit the text, the whole text shows.
    expect(textParts({ text, linked: null })).toEqual({ before: text, linked: '', after: '' });
    expect(textParts({ text, linked: { start: 20, end: 90, link: { kind: 'aboutYou' } } }).before).toBe(text);
    expect(textParts({ text, linked: { start: 5, end: 5, link: { kind: 'aboutYou' } } }).before).toBe(text);
  });

  it('leads each kind of source to its page', () => {
    expect(linkPath('home', { kind: 'message', assistantId: 'nora', messageId: 'm' })).toBe('/s/home/a/nora');
    expect(linkPath('home', { kind: 'openWork', assistantId: 'nora' })).toBe('/s/home/a/nora/open-work');
    expect(linkPath('home', { kind: 'memory', assistantId: 'nora' })).toBe('/s/home/a/nora/memory');
    expect(linkPath('home', { kind: 'routine', assistantId: 'nora' })).toBe('/s/home/a/nora/routines');
    expect(linkPath('home', { kind: 'file', fileId: 'f' })).toBe('/s/home/files');
    expect(linkPath('home', { kind: 'aboutYou' })).toBe('/settings/account/about-you');
    expect(linkPath('home', { kind: 'spaceAbout' })).toBe('/settings/space/home/about-you');
    // What a round read by itself opens outside Yana, and only a web address does.
    const mail = 'https://mail.example/m/41';
    expect(linkPath('home', { kind: 'plugin', plugin: 'Mail', url: mail })).toBeNull();
    expect(linkAddress({ kind: 'plugin', plugin: 'Mail', url: mail })).toBe(mail);
    expect(linkAddress({ kind: 'web', url: 'https://example.com/a' })).toBe('https://example.com/a');
    expect(linkAddress({ kind: 'plugin', plugin: 'Mail', url: null })).toBeNull();
    expect(linkAddress({ kind: 'plugin', plugin: 'Mail', url: 'javascript:alert(1)' })).toBeNull();
    expect(linkAddress({ kind: 'memory', assistantId: 'nora' })).toBeNull();
  });

  it('carries the idea and its message to the chat', () => {
    expect(ideaState(idea('a'))).toEqual({
      idea: { id: 'a', message: 'List the steps to renew my passport, and show me first.', assistantId: 'nora' },
    });
  });

  it('tells the server which new ideas were seen, and takes the number off the side menu', async () => {
    const client = new QueryClient();
    client.setQueryData(['ideas-fresh', 'mira', 'home'], { count: 2 });
    const asked = server(() => new Response(null, { status: 204 }));
    await markSeen(client, scope, [idea('a'), idea('b', { fresh: false }), idea('c')]);
    expect(asked).toEqual([{ method: 'POST', path: '/api/spaces/home/ideas/seen', body: { ids: ['a', 'c'] } }]);
    expect(client.getQueryData(['ideas-fresh', 'mira', 'home'])).toEqual({ count: 0 });
    // Opening the page counts without any idea too.
    await markSeen(client, scope, []);
    expect(asked[1]?.body).toEqual({ ids: [] });
  });

  it('tells the server of an opening once, and again only of ideas that it was not told', () => {
    const shown = [idea('a'), idea('b', { fresh: false }), idea('c')];
    // The first reading, with ideas and without.
    expect(newToTell(shown, null)?.map((each) => each.id)).toEqual(['a', 'c']);
    expect(newToTell([], null)).toEqual([]);
    // The same again, fewer after Not for me, and none: nothing to tell.
    expect(newToTell(shown, new Set(['a', 'c']))).toBeNull();
    expect(newToTell([idea('c')], new Set(['a', 'c']))).toBeNull();
    expect(newToTell([], new Set())).toBeNull();
    // A round brought one more.
    expect(newToTell([...shown, idea('d')], new Set(['a', 'c']))?.map((each) => each.id)).toEqual(['a', 'c', 'd']);
  });

  it('keeps the time of the page’s reading when a card is taken off, and when reading it again fails', async () => {
    const client = new QueryClient();
    const key = ['ideas', 'mira', 'home'];
    client.setQueryData<IdeasRead>(key, { state: 'ready', ideas: [idea('a'), idea('b')], readAt: 1000 });
    server(() => new Response(null, { status: 204 }));
    await refuseIdea(client, scope, 'a');
    expect(client.getQueryData<IdeasRead>(key)).toMatchObject({ readAt: 1000, ideas: [{ id: 'b' }] });
    await client
      .fetchQuery({
        queryKey: key,
        queryFn: () => Promise.reject(new Error('Not connected')),
        staleTime: 0,
      })
      .catch(() => null);
    expect(client.getQueryData<IdeasRead>(key)?.readAt).toBe(1000);
  });

  it('keeps the number off the side menu when a count that was asked for earlier answers late', async () => {
    const client = new QueryClient();
    const key = ['ideas-fresh', 'mira', 'home'];
    let answerLate: (value: { count: number }) => void = () => {};
    const late = client
      .fetchQuery({ queryKey: key, queryFn: () => new Promise<{ count: number }>((done) => (answerLate = done)) })
      .catch(() => null);
    server(() => new Response(null, { status: 204 }));
    await markSeen(client, scope, [idea('a')]);
    answerLate({ count: 1 });
    await late;
    expect(client.getQueryData(key)).toEqual({ count: 0 });
  });

  it('takes a refused idea off the page at once, also when the page that was asked for earlier answers late', async () => {
    const client = new QueryClient();
    const key = ['ideas', 'mira', 'home'];
    const page: IdeasPage = { state: 'ready', ideas: [idea('a'), idea('b'), idea('c')] };
    client.setQueryData(key, page);
    let answerLate: (value: IdeasPage) => void = () => {};
    const late = client
      .fetchQuery({ queryKey: key, queryFn: () => new Promise<IdeasPage>((done) => (answerLate = done)) })
      .catch(() => null);
    const shown = () => client.getQueryData<IdeasPage>(key)?.ideas.map((each) => each.id);
    // What the page shows while the server is asked.
    let meanwhile: string[] | undefined;
    const asked = server(() => {
      meanwhile = shown();
      return new Response(null, { status: 204 });
    });
    await refuseIdea(client, scope, 'b');
    answerLate(page);
    await late;
    expect(meanwhile).toEqual(['a', 'c']);
    expect(shown()).toEqual(['a', 'c']);
    expect(asked).toEqual([{ method: 'POST', path: '/api/spaces/home/ideas/b/refuse', body: undefined }]);
  });

  it('puts a refused idea back at its place when the server did not hear it, and reads the page again', async () => {
    const client = new QueryClient();
    const key = ['ideas', 'mira', 'home'];
    client.setQueryData<IdeasPage>(key, { state: 'ready', ideas: [idea('a'), idea('b'), idea('c')] });
    const shown = () => client.getQueryData<IdeasPage>(key)?.ideas.map((each) => each.id);
    // Not connected.
    vi.stubGlobal('sessionStorage', { getItem: () => null });
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(refuseIdea(client, scope, 'b')).rejects.toThrow();
    expect(shown()).toEqual(['a', 'b', 'c']);
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    server(() => new Response(null, { status: 500 }));
    await expect(refuseIdea(client, scope, 'c')).rejects.toThrow();
    expect(shown()).toEqual(['a', 'b', 'c']);
    // Two at once that both fail: both come back.
    await Promise.allSettled([refuseIdea(client, scope, 'a'), refuseIdea(client, scope, 'b')]);
    expect(shown()?.toSorted()).toEqual(['a', 'b', 'c']);
  });

  it('shows nothing that was read before a change of the settings', async () => {
    const client = new QueryClient();
    client.setQueryData<IdeasPage>(['ideas', 'mira', 'home'], { state: 'ready', ideas: [idea('a')] });
    client.setQueryData(['ideas-fresh', 'mira', 'home'], { count: 1 });
    client.setQueryData(['assistants', 'home'], []);
    await forgetIdeas(client);
    expect(client.getQueryData(['ideas', 'mira', 'home'])).toBeUndefined();
    expect(client.getQueryData(['ideas-fresh', 'mira', 'home'])).toBeUndefined();
    expect(client.getQueryData(['assistants', 'home'])).toEqual([]);
  });
});

it('says how a round that the page waited for ended', () => {
  const since = '2027-01-01T10:00:00.000Z';
  const round = { running: false, since: null };
  expect(endOf({ ...round, at: '2027-01-01T10:00:20.000Z', outcome: 'ideas' }, since)).toBe('ideas');
  // The round before, as it was: this one had nothing to read.
  expect(endOf({ ...round, at: '2026-12-25T10:00:00.000Z', outcome: 'ideas' }, since)).toBe('none');
  // Broken off, as by a restart.
  expect(endOf({ ...round, at: null, outcome: null }, since)).toBe('failed');
});

it('finds the name of the assistant in the text of an idea', () => {
  expect(aroundName('The neon sign. Neon or Neo can check.', 'Neo')).toEqual({
    before: 'The neon sign. Neon or ',
    word: 'Neo',
    after: ' can check.',
  });
  expect(aroundName('Mary Ann’s list.', 'Mary Ann')).toEqual({ before: '', word: 'Mary', after: ' Ann’s list.' });
  // A letter that stands on an Arabic name stays with it.
  expect(aroundName('يمكن لسارة أن تساعد.', 'سارة')).toEqual({ before: 'يمكن ', word: 'لسارة', after: ' أن تساعد.' });
  expect(aroundName('Nobody is named.', 'Neo')).toBeNull();
});
