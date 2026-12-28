import { LOOKS, type Look } from '@app/contracts';
import { useSyncExternalStore } from 'react';

// The look: a set of colors, fonts and backgrounds (`looks` in packages/design). The account has it; this browser keeps
// a copy, which index.html applies before the first paint. Yana's own look has no mark on the page.

export const LOOK_KEY = 'yana.look';

const OWN: Look = LOOKS[0];

export function savedLook(): Look {
  const value = localStorage.getItem(LOOK_KEY);
  return LOOKS.find((look) => look === value) ?? OWN;
}

const listeners = new Set<() => void>();

// Shows the account's look, or Yana's own when nobody is signed in.
export function showLook(look: Look = OWN) {
  // The page, not the kept copy, which another tab may have changed.
  if (look === (document.documentElement.getAttribute('data-look') ?? OWN)) return;
  if (look === OWN) {
    localStorage.removeItem(LOOK_KEY);
    document.documentElement.removeAttribute('data-look');
  } else {
    localStorage.setItem(LOOK_KEY, look);
    document.documentElement.setAttribute('data-look', look);
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useLook = () => useSyncExternalStore(subscribe, savedLook, () => OWN);
