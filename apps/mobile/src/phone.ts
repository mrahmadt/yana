import * as SecureStore from 'expo-secure-store';

// This phone as its Yana server knows it: the secret with which the app speaks for itself when its page is closed.
// In the keychain, where the iOS notification extension reads it too (plugins/notification-service).
export type Phone = { server: string; secret: string };

const KEY = 'yana.phone';
// Read also while the phone is locked, once it was unlocked after a start: a push or a place comes at any time.
const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export async function readPhone(): Promise<Phone | null> {
  try {
    const { server, secret } = JSON.parse((await SecureStore.getItemAsync(KEY, OPTIONS)) ?? '') as Partial<Phone>;
    return typeof server === 'string' && typeof secret === 'string' ? { server, secret } : null;
  } catch {
    return null;
  }
}

export const savePhone = (phone: Phone) => SecureStore.setItemAsync(KEY, JSON.stringify(phone), OPTIONS);

// The app leaves this server: it stops telling this phone anything.
export async function forgetPhone(): Promise<void> {
  const phone = await readPhone();
  await SecureStore.deleteItemAsync(KEY, OPTIONS);
  if (phone) await askServer(phone, 'DELETE', '/api/phone').catch(() => {});
}

// Throws when the server does not answer, or refuses.
export async function askServer(phone: Phone, method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 15_000);
  try {
    const response = await fetch(`${phone.server}${path}`, {
      method,
      credentials: 'omit',
      signal: stop.signal,
      headers: {
        authorization: `Bearer ${phone.secret}`,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) throw new ServerRefused(response.status);
    return response.status === 204 ? null : ((await response.json()) as unknown);
  } finally {
    clearTimeout(timer);
  }
}

export class ServerRefused extends Error {
  constructor(readonly status: number) {
    super(`The server answered ${status}`);
  }
}
