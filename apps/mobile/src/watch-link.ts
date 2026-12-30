import type { WatchGrant } from '@app/contracts';
import { type NativeModule, requireOptionalNativeModule } from 'expo';
import { fetch } from 'expo/fetch';
import * as SecureStore from 'expo-secure-store';
import { AppState, Platform } from 'react-native';
import { serverOrigin } from '../../desktop/src/rules';
import { shownLanguage } from './language';
import { readPhone } from './phone';

declare class WatchLink extends NativeModule<{ onReachable(): void }> {
  state(): Promise<'none' | 'paired' | 'reachable'>;
  pair(server: string, language: string, link: string, token: string, person: string): Promise<boolean>;
  clear(link: string): Promise<void>;
}

const device = () =>
  Platform.OS === 'ios' && !Platform.isPad ? requireOptionalNativeModule<WatchLink>('WatchLink') : null;

// The iPhone can revoke this one link. The bearer that can read and act goes to the Watch.
type Removal = { server: string; link: string; removalKey: string };
type Kept = Removal & { person: string };
const KEY = 'yana.watch';
const PENDING = 'yana.watch.removals';
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const id = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const https = (server: string) => server.startsWith('https://') && serverOrigin(server) === server;

function kept(): Kept | null {
  try {
    const value = SecureStore.getItem(KEY);
    return value ? (JSON.parse(value) as Kept) : null;
  } catch {
    return null;
  }
}

function pending(): Removal[] {
  return JSON.parse(SecureStore.getItem(PENDING) || '[]');
}

// Keep a failed removal across restarts, even if a new account pairs in the meantime.
async function remove({ server, link, removalKey }: Removal) {
  if (!https(server) || !id.test(link)) return;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 15_000);
  try {
    const reply = await fetch(`${server}/api/phone/watch/${link}`, {
      method: 'DELETE',
      credentials: 'omit',
      redirect: 'error',
      signal: stop.signal,
      headers: { authorization: `Bearer ${removalKey}` },
    });
    if (reply.status === 204) {
      const rest = pending().filter((item) => item.server !== server || item.link !== link);
      SecureStore.setItem(PENDING, JSON.stringify(rest), options);
    }
  } catch {
    // Retry from the saved origin the next time the app opens.
  } finally {
    clearTimeout(timer);
  }
}

export function forgetWatch(link?: string, revoked = false) {
  const native = device();
  if (!native) return;
  const before = kept();
  if (!before || (link !== undefined && before.link !== link)) return;
  void native.clear(before.link).catch(() => {});
  try {
    if (!revoked && before.removalKey) {
      const removal = { server: before.server, link: before.link, removalKey: before.removalKey };
      SecureStore.setItem(PENDING, JSON.stringify([...pending(), removal]), options);
      void remove(removal);
    }
    SecureStore.setItem(KEY, '', options);
  } catch {
    // A locked keychain must not stop sign-out or a change of server.
  }
}

type Call = 'watch-status' | 'watch-link' | 'watch-pair' | 'watch-clear';
export const isWatchCall = (name: string): name is Call =>
  name === 'watch-status' || name === 'watch-link' || name === 'watch-pair' || name === 'watch-clear';

// One per server view. A reply belongs to the page and account that asked, while the app was open.
export function watchBridge(server: string) {
  const native = device();
  if (!native) return null;
  const secure = https(server);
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
      const changed = () => {
        if (!closed && active() && secure) notify();
      };
      const opened = () => {
        if (!active()) return;
        try {
          for (const item of pending()) void remove(item);
        } catch {
          // The keychain can still be locked during the transition to active.
        }
        if (!secure) return;
        if (person) checkOwner();
        const at = revision;
        // Settings may have opened under the lock. A saved link works out of range too.
        void state().then(() => {
          if (at === revision) changed();
        });
      };
      const watch = native.addListener('onReachable', changed);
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
      if (name === 'watch-clear') {
        const { link, revoked } = (args ?? {}) as { link?: string; revoked?: boolean };
        if (!secure || typeof link !== 'string') return null;
        if (pairing === link) cancel();
        if (kept()?.server === server) forgetWatch(link, revoked === true);
        return null;
      }
      if (!secure) return name === 'watch-pair' ? false : null;
      if (!active()) return false;
      if (name === 'watch-link') {
        // Registration comes before the page tells us who signed in. Never wake the Watch.
        const before = kept();
        if (pairing || before?.server !== server || before.person !== args || !before.removalKey) return null;
        return before.link;
      }

      const { link, token, removalKey, person: owner } = (args ?? {}) as Partial<WatchGrant>;
      if (!person || pairing || owner !== person || typeof link !== 'string' || !id.test(link)) return false;
      if (typeof token !== 'string' || !/^[\w-]+$/.test(token)) return false;
      if (typeof removalKey !== 'string' || !/^[\w-]{43}$/.test(removalKey) || removalKey === token) return false;
      pairing = link;
      revision++;
      const attempt = revision;
      try {
        const phone = await readPhone();
        if (
          phone?.server !== server ||
          token === phone.secret ||
          removalKey === phone.secret ||
          (await state()) !== 'reachable'
        )
          return false;
        if (!active() || revision !== attempt) return false;
        // Remember the link before sending: the person can leave while the Watch is writing its keychain.
        try {
          const previous = kept();
          if (previous && previous.link !== link) forgetWatch(previous.link);
          SecureStore.setItem(KEY, JSON.stringify({ server, person: owner, link, removalKey }), options);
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
