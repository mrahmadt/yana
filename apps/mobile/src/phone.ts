import * as SecureStore from 'expo-secure-store';
import { sendNotes } from './notes';
import { reloadWidgets } from './widget';

// This phone as its Yana server knows it: the secret with which the app speaks for itself when its page is closed.
// In the keychain, where the iOS notification extension reads it too (plugins/notification-service).
// `person`: whose it is; an older server does not say.
export type Phone = { server: string; secret: string; person?: string };

const KEY = 'yana.phone';
// A server that the app left while it did not answer: it is told later, or it would go on notifying this phone.
const OLD = 'yana.phone.old';
// Read also while the phone is locked, once it was unlocked after a start: a push or a place comes at any time.
const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export const readPhone = () => readKept(KEY);

async function readKept(key: string): Promise<Phone | null> {
  try {
    const { server, secret } = JSON.parse((await SecureStore.getItemAsync(key, OPTIONS)) ?? '') as Partial<Phone>;
    return typeof server === 'string' && typeof secret === 'string' ? { server, secret } : null;
  } catch {
    return null;
  }
}

export async function savePhone(phone: Phone): Promise<void> {
  await SecureStore.setItemAsync(KEY, JSON.stringify(phone), OPTIONS);
  // Android's notes are sent with what the widgets were told.
  void reloadWidgets()
    .finally(sendNotes)
    .catch(() => {});
}

// The app leaves this server: it stops telling this phone anything.
export async function forgetPhone(): Promise<void> {
  const phone = await readPhone();
  await SecureStore.deleteItemAsync(KEY, OPTIONS);
  void reloadWidgets();
  if (!phone) return;
  await SecureStore.setItemAsync(OLD, JSON.stringify(phone), OPTIONS);
  await forgetOldPhone();
}

export async function forgetOldPhone(): Promise<void> {
  const phone = await readKept(OLD);
  if (!phone) return;
  try {
    await askServer(phone, 'DELETE', '/api/phone');
  } catch (cause) {
    // Refused: the server does not know this phone any more.
    if (!(cause instanceof ServerRefused) || cause.status >= 500) return;
  }
  await SecureStore.deleteItemAsync(OLD, OPTIONS);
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
