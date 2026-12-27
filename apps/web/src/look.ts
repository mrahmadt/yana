import { useSyncExternalStore } from 'react';

// The look: a set of colors, fonts and backgrounds (`looks` in packages/design). Kept in this browser, like the theme;
// index.html applies it before the first paint. The first is Yana's own, which has no mark on the page.
export const LOOKS = ['sky', 'navy', 'saffron'] as const;
export type Look = (typeof LOOKS)[number];

export const LOOK_KEY = 'yana.look';

export function savedLook(): Look {
  const value = localStorage.getItem(LOOK_KEY);
  return LOOKS.find((look) => look === value) ?? 'sky';
}

const listeners = new Set<() => void>();

export function chooseLook(look: Look) {
  if (look === 'sky') {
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

export const useLook = () => useSyncExternalStore(subscribe, savedLook, () => 'sky' as const);
