import { useSyncExternalStore } from 'react';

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
