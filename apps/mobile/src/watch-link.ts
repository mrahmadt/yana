import type { WatchGrant } from '@app/contracts';
import { type NativeModule, requireOptionalNativeModule } from 'expo';
import * as SecureStore from 'expo-secure-store';
import { AppState, Platform } from 'react-native';
import { serverOrigin } from '../../desktop/src/rules';
import { shownLanguage } from './language';
import { readPhone } from './phone';

declare class WatchLink extends NativeModule<{ onReachable(): void }> {
  state(): Promise<'none' | 'paired' | 'reachable'>;
  pair(server: string, language: string, link: string, token: string, person: string): Promise<boolean>;
  link(): Promise<string | null>;
  clear(link: string): Promise<void>;
}

const device = () =>
  Platform.OS === 'ios' && !Platform.isPad ? requireOptionalNativeModule<WatchLink>('WatchLink') : null;

// Only enough to clear the right Watch after a restart. Its bearer goes straight to the Watch.
type Kept = { server: string; person: string; link: string };
const KEY = 'yana.watch';
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

function kept(): Kept | null {
  try {
    const value = SecureStore.getItem(KEY);
    return value ? (JSON.parse(value) as Kept) : null;
  } catch {
    return null;
  }
}

export function forgetWatch(link?: string) {
  const native = device();
  if (!native) return;
  const before = kept();
  if (!before || (link !== undefined && before.link !== link)) return;
  void native.clear(before.link).catch(() => {});
  try {
    SecureStore.setItem(KEY, '', options);
  } catch {
    // A locked keychain must not stop sign-out or a change of server.
  }
}

type Call = 'watch-status' | 'watch-link' | 'watch-pair' | 'watch-clear';
const id = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
export const isWatchCall = (name: string): name is Call =>
  name === 'watch-status' || name === 'watch-link' || name === 'watch-pair' || name === 'watch-clear';

// One per server view. A reply belongs to the page and account that asked, while the app was open.
export function watchBridge(server: string) {
  const native = device();
  if (!native) return null;
  const secure = server.startsWith('https://') && serverOrigin(server) === server;
  let unlocked = false;
  let person: string | undefined;
  let revision = 0;
  let pairing: string | undefined;
  const state = () => native.state().catch(() => 'none');
  const active = () => unlocked && AppState.currentState === 'active';
  const cancel = () => {
    revision++;
    pairing = undefined;
  };

  const checkOwner = () => {
    const before = kept();
    if (before && (before.server !== server || before.person !== person)) forgetWatch(before.link);
  };

  return {
    open(notify: () => void) {
      let closed = false;
      unlocked = true;
      const reachable = () => {
        if (!closed && active() && secure) notify();
      };
      const opened = () => {
        if (!active() || !secure) return;
        if (person) checkOwner();
        const at = revision;
        void state().then((status) => {
          if (at === revision && status === 'reachable') reachable();
        });
      };
      const watch = native.addListener('onReachable', reachable);
      const app = AppState.addEventListener('change', (state) => {
        if (closed) return;
        if (state === 'active') opened();
        else revision++;
      });
      opened();
      return () => {
        revision++;
        closed = true;
        unlocked = false;
        watch.remove();
        app.remove();
      };
    },

    started() {
      cancel();
      person = undefined;
    },

    registered(owner: string | undefined) {
      if (person !== owner) cancel();
      person = owner;
      if (active() && secure) checkOwner();
    },

    leave() {
      cancel();
      person = undefined;
      if (secure && kept()?.server === server) forgetWatch();
    },

    async call(name: Call, args?: unknown) {
      const at = revision;
      const current = () => at === revision && active();
      if (name === 'watch-status') {
        if (!secure) return 'insecure';
        return active() && (await state()) !== 'none' && current() ? 'available' : 'unsupported';
      }
      if (!secure || !active() || !person) return name === 'watch-pair' ? false : null;
      if (name === 'watch-clear') {
        if (typeof args === 'string') {
          if ((pairing ?? kept()?.link) === args) cancel();
          forgetWatch(args);
        }
        return null;
      }
      if (name === 'watch-link') {
        const before = kept();
        if (pairing || before?.server !== server || before.person !== person) return null;
        const link = await native.link().catch(() => null);
        return current() && link === before.link ? link : null;
      }

      const { link, token, person: owner } = (args ?? {}) as Partial<WatchGrant>;
      if (pairing || owner !== person || typeof link !== 'string' || !id.test(link)) return false;
      if (typeof token !== 'string' || !/^[\w-]+$/.test(token)) return false;
      pairing = link;
      revision++;
      const attempt = revision;
      try {
        const phone = await readPhone();
        if (phone?.server !== server || token === phone.secret || (await state()) !== 'reachable') return false;
        if (!active() || revision !== attempt) return false;
        // Remember the link before sending: the person can leave while the Watch is writing its keychain.
        try {
          SecureStore.setItem(KEY, JSON.stringify({ server, person: owner, link }), options);
        } catch {
          return false;
        }
        const ok = await native.pair(server, shownLanguage(), link, token, owner).catch(() => false);
        if (ok && active() && revision === attempt) return true;
        forgetWatch(link);
        return false;
      } finally {
        if (pairing === link) pairing = undefined;
      }
    },
  };
}
