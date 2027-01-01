import { type RefObject, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { usePhone } from '../phone/bridge';

// In the iPhone app a swipe from the screen's edge opens the side menu on the pages people move between, and goes one
// page back on the pages under them, as everywhere on an iPhone. Android keeps both edges for its own Back.

// An assistant's page with its tabs, a group's chat, and the places of a space in the side menu.
const MENU_PAGES = /^\/s\/[^/]+(\/(a\/[^/]+(\/[^/]+)?|g\/[^/]+|ideas|files|activity|plugins|saved-replies))?\/?$/;
// The pages of the settings menu, which opens there; an item of the vault goes back to the list.
const SETTINGS_PAGES = /^\/settings\/(account|server|(assistant|space)\/[^/]+)\/[^/]+(\/payments)?\/?$/;
// `search`: an open saved reply goes back to the list, which has the same path.
export const swipeOpensMenu = (path: string, search = '') =>
  (path === '/' || MENU_PAGES.test(path) || SETTINGS_PAGES.test(path)) &&
  !(path.endsWith('/saved-replies') && new URLSearchParams(search).has('reply'));

// How deep a page is, for the move between two pages (phone/moves.ts): the pages people move between are 0, the
// settings menu as a page of its own is 1 and its pages 2; a page under any of them is one deeper.
export function pageDepth(path: string, search = ''): number {
  if (/^\/settings\/?$/.test(path)) return 1;
  if (path.startsWith('/settings/')) return SETTINGS_PAGES.test(path) ? 2 : 3;
  return swipeOpensMenu(path, search) ? 0 : 1;
}

// `shown`: how much of the menu shows, 0 to 1. `speed`: in screen points a millisecond, towards open. A flick decides
// by its direction, a slow swipe by where it ends.
export const staysOpen = (shown: number, speed: number) => (Math.abs(speed) > 0.3 ? speed > 0 : shown > 0.5);

// Where a swipe may begin, how far a finger goes before it counts, and how long the menu takes to come to rest.
const EDGE_PX = 28;
const START_PX = 6;
const REST_MS = 200;

type Swipe = { x: number; y: number; from: 0 | 1; moving: boolean; shown: number; at: number; speed: number };

export function useMenuSwipe(menu: RefObject<HTMLElement | null>, opens: boolean, setOpen: (open: boolean) => void) {
  const phone = usePhone();
  const iphone = phone?.platform === 'ios' ? phone : undefined;
  // The app has given its own back swipe up. An older app does not know the question and keeps it.
  const [given, setGiven] = useState(false);
  const set = useRef(setOpen);
  set.current = setOpen;

  useEffect(() => {
    if (!iphone || !opens) return;
    let here = true;
    iphone.call('back-swipe', false).then(
      () => here && setGiven(true),
      () => {},
    );
    return () => {
      here = false;
      setGiven(false);
      iphone.call('back-swipe', true).catch(() => {});
    };
  }, [iphone, opens]);

  useEffect(() => {
    if (!iphone) return;
    let swipe: Swipe | null = null;
    let resting = false;
    const toStart = () => (document.documentElement.dir === 'rtl' ? -1 : 1);
    const parts = () => {
      const side = menu.current;
      return side && { side, backdrop: side.parentElement?.querySelector<HTMLElement>('.drawer-backdrop') };
    };
    const shift = (shown: number) => `translateX(${(shown - 1) * 100 * toStart()}%)`;
    const show = (shown: number) => {
      const found = parts();
      if (!found) return;
      // The finger moves it: not the drawer's own slide (styles.css).
      found.side.parentElement?.setAttribute('data-dragged', '');
      found.side.style.transform = shift(shown);
      if (found.backdrop) found.backdrop.style.opacity = String(shown);
    };
    const clear = () => {
      const found = parts();
      found?.side.style.removeProperty('transform');
      found?.backdrop?.style.removeProperty('opacity');
    };
    const rest = async ({ shown }: Swipe, open: boolean) => {
      const found = parts();
      if (!found) return;
      resting = true;
      const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : REST_MS;
      const how = { duration, easing: 'ease-out', fill: 'forwards' as const };
      const end = open ? 1 : 0;
      const moves = [
        found.side.animate({ transform: [shift(shown), shift(end)] }, how),
        found.backdrop?.animate({ opacity: [shown, end] }, how),
      ];
      await Promise.allSettled(moves.map((move) => move?.finished));
      if (!open) flushSync(() => set.current(false));
      clear();
      for (const move of moves) move?.cancel();
      // The menu is where it belongs: the page takes that in first, or the drawer's own slide would play as well.
      void found.side.offsetWidth;
      found.side.parentElement?.removeAttribute('data-dragged');
      resting = false;
    };

    const start = (event: TouchEvent) => {
      const [touch] = event.touches;
      const side = menu.current;
      if (swipe?.moving) return;
      swipe = null;
      if (
        !touch ||
        !side ||
        event.touches.length > 1 ||
        resting ||
        document.querySelector('dialog[open], .sheet-scrim')
      )
        return;
      const open = side.classList.contains('open');
      const fromEdge = toStart() === 1 ? touch.clientX : window.innerWidth - touch.clientX;
      // On a wide screen the menu stands beside the page, or the person has hidden it.
      const wide =
        !open && (getComputedStyle(side).display !== 'none' || side.parentElement?.classList.contains('menu-hidden'));
      if (wide || (!open && !(given && fromEdge <= EDGE_PX))) return;
      const from = open ? 1 : 0;
      swipe = { x: touch.clientX, y: touch.clientY, from, moving: false, shown: from, at: event.timeStamp, speed: 0 };
    };
    const move = (event: TouchEvent) => {
      const [touch] = event.touches;
      if (!swipe || !touch) return;
      const along = (touch.clientX - swipe.x) * toStart();
      if (!swipe.moving) {
        const across = Math.abs(touch.clientY - swipe.y);
        if (Math.max(Math.abs(along), across) < START_PX) return;
        // Up or down, or the way that has nothing to show: the page scrolls as usual.
        if (across > Math.abs(along) || along > 0 === (swipe.from === 1) || !event.cancelable) {
          swipe = null;
          return;
        }
        swipe.moving = true;
        if (swipe.from === 0) {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          menu.current?.parentElement?.setAttribute('data-dragged', '');
          flushSync(() => set.current(true));
        }
      }
      event.preventDefault();
      const width = menu.current?.offsetWidth || 1;
      const shown = Math.min(1, Math.max(0, swipe.from + along / width));
      const passed = event.timeStamp - swipe.at;
      if (passed > 0) swipe.speed = ((shown - swipe.shown) * width) / passed;
      swipe.shown = shown;
      swipe.at = event.timeStamp;
      show(shown);
    };
    const end = (event: TouchEvent) => {
      const done = swipe;
      swipe = null;
      if (!done?.moving) return;
      // A finger that stopped before it was lifted has no speed.
      const speed = event.timeStamp - done.at > 80 ? 0 : done.speed;
      void rest(done, event.type === 'touchcancel' ? done.from === 1 : staysOpen(done.shown, speed));
    };
    document.addEventListener('touchstart', start, { passive: true });
    document.addEventListener('touchmove', move, { passive: false });
    document.addEventListener('touchend', end);
    document.addEventListener('touchcancel', end);
    return () => {
      document.removeEventListener('touchstart', start);
      document.removeEventListener('touchmove', move);
      document.removeEventListener('touchend', end);
      document.removeEventListener('touchcancel', end);
    };
  }, [iphone, given, menu]);
}
