import type { PhoneInput, PhoneRegistered } from '@app/contracts';
import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../api';

// What the phone app gives the server's page (apps/mobile/src/page-script.ts). Undefined in a browser and in Yana
// Desktop.
export interface PhoneBridge {
  platform: 'ios' | 'android';
  // The app's version.
  version: string;
  // Asks the app for something; rejects when this version of the app does not know it.
  call<Name extends keyof PhoneCalls>(name: Name, args?: PhoneCalls[Name]['args']): Promise<PhoneCalls[Name]['answer']>;
}

export type PhoneCalls = {
  // The app's own screen for choosing another server.
  'change-server': { args: undefined; answer: null };
  // What this server needs to know the phone; asks the person once whether Yana may send notifications.
  register: { args: undefined; answer: PhoneInput };
  registered: { args: PhoneRegistered; answer: null };
};

declare global {
  interface Window {
    yanaPhone?: PhoneBridge;
  }
}

// The app gives it before the page starts, or says so with this event when it comes later.
const subscribe = (changed: () => void) => {
  window.addEventListener('yana-phone', changed);
  return () => window.removeEventListener('yana-phone', changed);
};

export function usePhone(): PhoneBridge | undefined {
  return useSyncExternalStore(
    subscribe,
    () => window.yanaPhone,
    () => undefined,
  );
}

// Tells the server about this phone each time the app opens, for its notifications. Rendered once, by the app's frame,
// once the person is let in.
export function PhoneRegistration() {
  const phone = usePhone();
  useEffect(() => {
    // Without it Yana works as before, only without notifications; the next start tries again.
    if (phone) void register(phone).catch(() => {});
  }, [phone]);
  return null;
}

async function register(phone: PhoneBridge) {
  const input = await phone.call('register');
  await phone.call('registered', await api<PhoneRegistered>('PUT', '/api/phone', input));
}
