import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { snapshotRevision } from '../api';
import { earlyReads } from './early';

// The interface's text is not needed here.
vi.mock('../i18n', () => ({ i18n: { t: (key: string) => key } }));

const SPACE = '11111111-1111-4111-8111-111111111111';
const ASSISTANT = '22222222-2222-4222-8222-222222222222';
const PAGE = `/s/${SPACE}/a/${ASSISTANT}`;
const DETAILS = `/api/assistants/${ASSISTANT}`;
const CHAT = `${DETAILS}/chat?spaceId=${SPACE}`;

let sent: { path: string; early: string | null }[];
let status: number;

beforeEach(() => {
  sent = [];
  status = 200;
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
    sent.push({ path, early: new Headers(options.headers).get('profile-prefetch') });
    return Response.json({ from: 'early' }, { status, headers: { 'chat-revision': 'r1' } });
  });
});
afterEach(() => vi.unstubAllGlobals());

const usual = () => vi.fn(async () => ({ from: 'usual' }));

it('sends a chat page’s two reads, marked as early, and uses each answer once', async () => {
  const early = earlyReads();
  early.start(PAGE);
  expect(sent).toEqual([
    { path: CHAT, early: '1' },
    { path: DETAILS, early: '1' },
  ]);
  early.claim('sam');
  const read = usual();
  const chat = await early.take(CHAT, 'sam', read);
  expect(chat).toEqual({ from: 'early' });
  // The live feed compares this revision to know whether the chat must be read again.
  expect(snapshotRevision(chat)).toBe('r1');
  expect(await early.take(DETAILS, 'sam', read)).toEqual({ from: 'early' });
  expect(read).not.toHaveBeenCalled();
  expect(await early.take(CHAT, 'sam', read)).toEqual({ from: 'usual' });
});

it.each([
  ['belongs to nobody that the session knows', undefined],
  ['belongs to another person', 'kim'],
])('never shows an answer that %s', async (_, owner) => {
  const early = earlyReads();
  early.start(PAGE);
  early.claim(owner);
  expect(await early.take(CHAT, 'sam', usual())).toEqual({ from: 'usual' });
});

it.each([PAGE, '/settings'])('forgets unused answers when the page starts again at %s', async (next) => {
  const early = earlyReads();
  early.start(PAGE);
  // Nobody took them: the session could not be read, and another person signed in on this page.
  vi.stubGlobal('fetch', async () => Response.json({ from: 'second start' }));
  early.start(next);
  early.claim('kim');
  const expected = next === PAGE ? 'second start' : 'usual';
  expect(await early.take(CHAT, 'kim', usual())).toEqual({ from: expected });
  expect(await early.take(DETAILS, 'kim', usual())).toEqual({ from: expected });
});

it('reads as usual when the early read failed', async () => {
  status = 401;
  const early = earlyReads();
  early.start(PAGE);
  early.claim('sam');
  expect(await early.take(CHAT, 'sam', usual())).toEqual({ from: 'usual' });
});

it.each(['/', `/s/${SPACE}`, `${PAGE}/files`, `/s/${SPACE}/g/${ASSISTANT}`, '/s/x/a/y', '/settings'])(
  'sends nothing early for %s',
  (path) => {
    earlyReads().start(path);
    expect(sent).toEqual([]);
  },
);
