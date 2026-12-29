import type { Location, PhoneInput, PhoneRegistered, WatchGrant } from '@app/contracts';
import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../api';
import { useSession } from '../hooks';
import { useLook } from '../look';
import { startTouch } from './touch';

// What the phone app gives the server's page (apps/mobile/src/page-script.ts). Undefined in a browser and in Yana
// Desktop.
export interface PhoneBridge {
  platform: 'ios' | 'android';
  // The app's version.
  version: string;
  // iPhone: how large the person wants text, 1 being the usual; the event `yana-text-size` tells of a change. Android
  // makes the page's text larger by itself.
  textSize?: number;
  // Asks the app for something; rejects when this version of the app does not know it.
  call<Name extends keyof PhoneCalls>(name: Name, args?: PhoneCalls[Name]['args']): Promise<PhoneCalls[Name]['answer']>;
}

export type PhoneCalls = {
  // Before the person signs out: the iPhone deletes the notes that still wait for a connection, after asking. False:
  // they stay signed in.
  leave: { args: undefined; answer: boolean };
  // The app's own screen for choosing another server.
  'change-server': { args: undefined; answer: null };
  // What this server needs to know the phone; asks the person once whether Yana may send notifications.
  register: { args: undefined; answer: PhoneInput };
  registered: { args: PhoneRegistered; answer: null };
  // iPhone: only the Watch's own grant crosses to the Watch. Pairing succeeds after it acknowledges the grant.
  'watch-status': { args: undefined; answer: 'available' | 'insecure' | 'unsupported' };
  'watch-pair': { args: WatchGrant; answer: boolean };
  'watch-link': { args: undefined; answer: string | null };
  'watch-clear': { args: string; answer: null };
  // Whether the phone notices arrivals at saved places while the app is closed; `places-allow` asks the person first.
  'places-status': { args: undefined; answer: PlacesStatus };
  'places-allow': { args: undefined; answer: PlacesStatus };
  // The person's saved places changed: the phone reads them again.
  'places-changed': { args: undefined; answer: null };
  // Where the phone is now, after asking the person once whether Yana may know.
  here: { args: undefined; answer: Location | { problem: 'denied' | 'failed' } };
  // Before the phone may approve sign-ins: the person unlocks it once with Face ID, a fingerprint or its passcode.
  'approve-allow': { args: undefined; answer: { problem: 'no-lock' | 'cancelled' | null } };
  // The app's own lock: whether Yana asks for Face ID when it opens. Changing it asks the person first.
  lock: { args: undefined; answer: { on: boolean } };
  'lock-set': { args: boolean; answer: { problem: 'no-lock' | 'cancelled' | null } };
  // Voice typing. `device`: the phone's own speech service, which gives the words; `model`: a recording (M4A, base64)
  // for the server's model. While it listens the app sends the event `yana-voice` with a VoiceNews.
  'voice-start': {
    args: { way: 'device' | 'model'; language: string | null };
    answer: { problem: VoiceProblem | null };
  };
  'voice-finish': { args: undefined; answer: { text: string } | { audio: string } | { problem: VoiceProblem } };
  'voice-cancel': { args: undefined; answer: null };
  // The languages that the phone's speech service knows, and the one it listens for by itself.
  'voice-languages': { args: undefined; answer: { languages: string[]; own: string } };
  // iPhone: whether a swipe from the screen's edge goes one page back. True until the page says otherwise.
  'back-swipe': { args: boolean; answer: null };
  // A small tap that the hand feels.
  haptic: { args: 'light' | 'medium' | 'select' | 'success'; answer: null };
  // iPhone: the page makes room for the keyboard by itself, told by the event `yana-keyboard`. Otherwise the app makes
  // the page smaller.
  keyboard: { args: true; answer: null };
  // The page fills the whole screen, also behind the clock and the home bar, and keeps what matters away from them. The
  // answer is their size in points; the event `yana-edges` tells of a change. `right`: also behind the strip on the
  // right where an iPhone Duo has its clock. An app from before keeps the page beside it and does not name it.
  edges: { args: { right: true }; answer: Edges };
  // The computer's window fills the screen (chat/screen-panel.tsx): the phone may be turned on its side, its signs at the
  // top go, and what is beside the page is dark. It ends with false, and when the page starts again.
  'full-screen': { args: boolean; answer: null };
  // true: the clock and the other signs above the page are light, on the dark header under them;
  // false: as the theme has them.
  'light-clock': { args: boolean; answer: null };
  // What holding the app's icon offers. The page opens at `path`.
  'icon-actions': { args: IconAction[]; answer: null };
  // The direct way at home (direct.ts). From now on the web view accepts, at exactly this address, a certificate with
  // exactly this key, and no longer the one it was told before; null: none. An iPhone may still accept the earlier
  // server, with its same key, until the app closes, but no other key. The app always answers, and only once this is
  // in force: the page connects right after. It answers null also when it ignores an address that is not a private
  // one: the page's check then fails. It rejects only when it does not know the call.
  direct: { args: DirectPin | null; answer: null };
  // The first page is there: the app takes its own first picture away.
  shown: { args: undefined; answer: null };
  // What another app shared to Yana: the list, the content of one file of it by its place there (base64), and that it is
  // no longer needed.
  shared: { args: undefined; answer: SharedItem[] };
  'shared-file': { args: number; answer: string };
  'shared-done': { args: undefined; answer: null };
  // iPhone: the newest photos, small (JPEG, base64), after asking the person once; `asked`: that was just now, and then
  // there are none yet. `recent-photo`: one of them by its id, as it is sent (JPEG, base64).
  'recent-photos': { args: undefined; answer: { asked: boolean; allowed: boolean; photos: RecentPhoto[] } };
  'recent-photo': { args: string; answer: string };
  // The app's page in the phone's own settings.
  settings: { args: undefined; answer: null };
};
export type RecentPhoto = { id: string; name: string; picture: string };
export type SharedItem = { text: string } | { file: { name: string; type: string; size: number } };
// `url`: https, the host and the port, without a slash at the end. `key`: SHA-256 of the certificate's public key (SPKI),
// 64 lowercase hex digits.
export type DirectPin = { url: string; key: string };
export type IconAction = { id: 'chat' | 'dictate'; title: string; subtitle?: string; path: string };
export type Edges = { top: number; bottom: number; right?: number };
export type VoiceProblem = 'denied' | 'unavailable' | 'failed';
// How much of the page the keyboard covers, in points, and how long it takes to get there, in milliseconds.
export type KeyboardNews = { height: number; duration: number };
// `level`: how loud it is, about 0 to 1. `ended`: the phone stopped listening by itself.
export type VoiceNews = { level: number } | { ended: true };
// `precise`: the exact location, without which a place of 150 m is missed.
export type PlacesStatus = { allowed: boolean; precise: boolean };

declare global {
  interface Window {
    yanaPhone?: PhoneBridge;
  }
  interface WindowEventMap {
    'yana-watch': Event;
    'yana-voice': CustomEvent<VoiceNews>;
    'yana-keyboard': CustomEvent<KeyboardNews>;
    'yana-text-size': Event;
    'yana-edges': CustomEvent<Edges>;
    'yana-strip': Event;
  }
}

// The app gives it before the page starts, or says so with this event when it comes later.
const subscribe = (changed: () => void) => {
  window.addEventListener('yana-phone', changed);
  return () => window.removeEventListener('yana-phone', changed);
};

// Says on the page that it runs in the phone app, for what only looks or moves differently there (styles.css).
export function markPhone() {
  const mark = () => {
    if (!window.yanaPhone || document.documentElement.dataset.phone) return;
    document.documentElement.dataset.phone = window.yanaPhone.platform;
    startTouch();
  };
  mark();
  window.addEventListener('yana-phone', mark);
}

export function usePhone(): PhoneBridge | undefined {
  return useSyncExternalStore(
    subscribe,
    () => window.yanaPhone,
    () => undefined,
  );
}

// The header goes behind the phone's clock (`data-clock` in styles.css) once the app shows the clock in light letters.
// With an older app the clock keeps its light strip. Only in a look whose header needs it (`--light-clock`,
// packages/design). Rendered by the app's frame; `on`: the header is under the clock.
// Whether the page has the strip of an iPhone Duo's clock, for its buttons (touch.ts, styles.css).
export const useStrip = () =>
  useSyncExternalStore(
    (changed) => {
      window.addEventListener('yana-strip', changed);
      return () => window.removeEventListener('yana-strip', changed);
    },
    () => document.documentElement.dataset.strip !== undefined,
    () => false,
  );

export function LightClock({ on }: { on: boolean }) {
  const phone = usePhone();
  const look = useLook();
  // biome-ignore lint/correctness/useExhaustiveDependencies: another look may need the other clock.
  useEffect(() => {
    if (!phone || !on) return;
    const page = document.documentElement;
    if (getComputedStyle(page).getPropertyValue('--light-clock').trim() !== '1') return;
    const { dataset } = page;
    let here = true;
    phone.call('light-clock', true).then(
      () => {
        if (here) dataset.clock = '';
      },
      () => {},
    );
    return () => {
      here = false;
      delete dataset.clock;
      phone.call('light-clock', false).catch(() => {});
    };
  }, [phone, on, look]);
  return null;
}

// The app may stay open for weeks: coming back to it counts as opening it, at most this often.
const AGAIN_MS = 60 * 60_000;

// Tells the server about this phone each time the app opens, for its notifications. Rendered once, by the app's frame,
// once the person is let in.
export function PhoneRegistration() {
  const phone = usePhone();
  const userId = useSession().user?.id;
  useEffect(() => {
    if (phone && userId) return startPhoneRegistration(phone, userId);
  }, [phone, userId]);
  return null;
}

// Settings can be the first page after sign-in. Join its registration or try again if that failed.
let ensureRegistered: (() => Promise<void>) | undefined;
export const phoneReady = () => ensureRegistered?.();

export function startPhoneRegistration(phone: PhoneBridge, userId: string) {
  let last = 0;
  let registering: Promise<void> | undefined;
  let stopped = false;
  let checking = false;
  let again = false;
  const visible = () => !stopped && document.visibilityState === 'visible';

  // The Watch may come into reach while the phone stays open. Its check never rotates the phone's secret.
  const renew = async () => {
    if (!visible() || !last || registering || phone.platform !== 'ios' || window.location.protocol !== 'https:') return;
    if (checking) {
      again = true;
      return;
    }
    checking = true;
    do {
      again = false;
      // An older app does not know the call. A missing or replaced link never starts a new connection.
      const link = await phone.call('watch-link').catch(() => null);
      if (link && visible()) await api('POST', '/api/phone/watch/renew', { link }).catch(() => {});
    } while (again && visible());
    checking = false;
  };
  const register = async () => {
    const input = await phone.call('register');
    if (stopped) return;
    const result = await api<PhoneRegistered>('PUT', '/api/phone', input);
    if (stopped || result.person !== userId) return;
    await phone.call('registered', result);
    last = Date.now();
  };
  const ready = async () => {
    if (registering) return registering;
    if (!visible() || last) return;
    // Without it Yana works as before, only without notifications and arrivals; the next time tries again.
    registering = register().catch(() => {});
    await registering;
    registering = undefined;
    void renew();
  };
  const opened = () => {
    if (!visible()) return;
    if (Date.now() - last >= AGAIN_MS) last = 0;
    if (last) void renew();
    else void ready();
  };
  ensureRegistered = ready;
  opened();
  document.addEventListener('visibilitychange', opened);
  window.addEventListener('yana-watch', renew);
  return () => {
    stopped = true;
    ensureRegistered = undefined;
    document.removeEventListener('visibilitychange', opened);
    window.removeEventListener('yana-watch', renew);
  };
}
