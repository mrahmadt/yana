import { type RefObject, useEffect, useRef } from 'react';
import { showsSheets } from './sheet';
import { haptic } from './touch';

const START_PX = 10;
const ARMED_PX = 96;
const REST_MS = 200;

// In the phone app a row of a list is swiped towards its start for the risky action of its menu, as Delete in the lists
// of an iPhone. The action asks before it does anything.
export function useRowSwipe(inside: RefObject<HTMLElement | null>, action?: { label: string; onSelect: () => void }) {
  const now = useRef(action);
  now.current = action;
  const label = action?.label;
  useEffect(() => {
    const row = inside.current?.closest<HTMLElement>('.list > li, .agenda-list > li');
    if (!row || !label || !showsSheets()) return;
    const towards = document.documentElement.dir === 'rtl' ? 1 : -1;
    let swipe: { x: number; y: number; moving: boolean; by: number } | null = null;
    const show = (by: number) => {
      row.style.transform = `translateX(${by * towards}px)`;
      row.style.setProperty('--swiped', `${by}px`);
    };
    const clear = () => {
      row.style.removeProperty('transform');
      row.style.removeProperty('--swiped');
      delete row.dataset.swipe;
      delete row.dataset.armed;
    };
    const start = ({ touches, target }: TouchEvent) => {
      const [touch] = touches;
      // An open menu is inside the row in the page, but not on the screen.
      const free =
        touch && touches.length === 1 && !(target as Element).closest('.sheet-scrim, dialog, input, textarea');
      swipe = free ? { x: touch.clientX, y: touch.clientY, moving: false, by: 0 } : null;
    };
    const move = (event: TouchEvent) => {
      const [touch] = event.touches;
      if (!swipe || !touch) return;
      const by = (touch.clientX - swipe.x) * towards;
      if (!swipe.moving) {
        const down = Math.abs(touch.clientY - swipe.y);
        if (Math.max(Math.abs(by), down) < START_PX) return;
        if (by < down * 1.5 || !event.cancelable) {
          swipe = null;
          return;
        }
        swipe.moving = true;
        row.dataset.swipe = label;
      }
      event.preventDefault();
      swipe.by = Math.max(0, Math.min(by, row.offsetWidth));
      const armed = swipe.by >= ARMED_PX;
      if (armed !== 'armed' in row.dataset) {
        if (armed) row.dataset.armed = '';
        else delete row.dataset.armed;
        haptic('select');
      }
      show(swipe.by);
    };
    const end = async (event: TouchEvent) => {
      const done = swipe;
      swipe = null;
      if (!done?.moving) return;
      if (event.type === 'touchend' && done.by >= ARMED_PX) now.current?.onSelect();
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const how = { duration: still ? 0 : REST_MS, easing: 'ease-out' };
      await row.animate({ transform: [row.style.transform, 'none'] }, how).finished.catch(() => {});
      if (!swipe) clear();
    };
    row.addEventListener('touchstart', start, { passive: true });
    row.addEventListener('touchmove', move, { passive: false });
    row.addEventListener('touchend', end);
    row.addEventListener('touchcancel', end);
    return () => {
      row.removeEventListener('touchstart', start);
      row.removeEventListener('touchmove', move);
      row.removeEventListener('touchend', end);
      row.removeEventListener('touchcancel', end);
      clear();
    };
  }, [inside, label]);
}
