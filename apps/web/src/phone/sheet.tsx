import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

// In the phone app a dialog and a menu are a sheet: it comes up from the bottom, a finger can pull it down to close it,
// and it slides away when it closes. The looks and the way in are in styles.css (`data-phone`).
export const showsSheets = () =>
  typeof window !== 'undefined' && Boolean(window.yanaPhone) && window.matchMedia('(max-width: 47.99rem)').matches;

const EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';
const START_PX = 6;
// The top of a sheet, where a finger always holds the sheet and not what is in it.
const TOP_PX = 56;

const duration = () => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250);

// Whether a finger that let go closes the sheet. `speed`: in screen points a millisecond, downwards.
export const pulledAway = (pulled: number, height: number, speed: number) =>
  speed > 0.3 || (speed > -0.3 && pulled > height / 3);

// What closes goes from the page at once: a picture of it slides away in its place.
function slideAway(box: HTMLElement) {
  const scrim = document.createElement('div');
  if (!duration() || !scrim.showPopover) return;
  const copy = box.cloneNode(true) as HTMLElement;
  // A copy has what was written in the page, not what the person typed.
  const typed = box.querySelectorAll<HTMLInputElement>('input, textarea, select');
  copy.querySelectorAll<HTMLInputElement>('input, textarea, select').forEach((field, index) => {
    const from = typed[index];
    if (!from || from.type === 'file') return;
    field.value = from.value;
    field.checked = from.checked;
  });
  // A page in a frame would load, and run, once more.
  for (const frame of copy.querySelectorAll('iframe')) frame.remove();
  scrim.className = 'sheet-scrim leaving';
  scrim.popover = 'manual';
  scrim.inert = true;
  scrim.append(copy);
  document.body.append(scrim);
  scrim.showPopover();
  copy.scrollTop = box.scrollTop;
  const how = { duration: duration(), easing: EASE, fill: 'forwards' as const };
  scrim.animate({ backgroundColor: 'transparent' }, how);
  copy.animate({ transform: 'translateY(100%)' }, how).finished.finally(() => scrim.remove());
}

// The grip at the top of a sheet, and all that a sheet does. It stands first in the box that is the sheet.
export function SheetGrip({ onClose }: { onClose: (() => void) | undefined }) {
  const [sheet] = useState(showsSheets);
  const grip = useRef<HTMLSpanElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const box = grip.current?.closest<HTMLElement>('.dialog, .menu');
    if (!box) return;
    const page = window.location.pathname;
    let pull: { x: number; y: number; moving: boolean; down: number; at: number; speed: number } | null = null;
    let gone = false;

    const start = ({ touches, target, timeStamp }: TouchEvent) => {
      const [touch] = touches;
      pull = null;
      if (!touch || touches.length > 1 || gone || !close.current) return;
      // A menu inside a dialog is a sheet of its own.
      if ((target as Element).closest('.dialog, .menu') !== box) return;
      if (touch.clientY - box.getBoundingClientRect().top > TOP_PX) {
        // Below the top the finger scrolls first, and what is being filled in is not thrown away by a slip.
        if (box.querySelector('input, textarea, select, [contenteditable]')) return;
        for (let at = target as Element | null; at && at !== box.parentElement; at = at.parentElement)
          if (at.scrollTop > 0) return;
      }
      pull = { x: touch.clientX, y: touch.clientY, moving: false, down: 0, at: timeStamp, speed: 0 };
    };
    const move = (event: TouchEvent) => {
      const [touch] = event.touches;
      if (!pull || !touch) return;
      const down = touch.clientY - pull.y;
      if (!pull.moving) {
        const across = Math.abs(touch.clientX - pull.x);
        if (Math.max(Math.abs(down), across) < START_PX) return;
        if (down < across || !event.cancelable) {
          pull = null;
          return;
        }
        pull.moving = true;
        box.style.animation = 'none';
      }
      event.preventDefault();
      const now = event.timeStamp;
      const shown = Math.max(0, down);
      if (now > pull.at) pull.speed = (shown - pull.down) / (now - pull.at);
      pull.down = shown;
      pull.at = now;
      box.style.transform = `translateY(${shown}px)`;
    };
    const end = async (event: TouchEvent) => {
      const done = pull;
      pull = null;
      if (!done?.moving) return;
      // A finger that stopped before it was lifted has no speed.
      const speed = event.timeStamp - done.at > 80 ? 0 : done.speed;
      const away =
        event.type !== 'touchcancel' && Boolean(close.current) && pulledAway(done.down, box.offsetHeight, speed);
      const how = { duration: duration(), easing: EASE, fill: 'forwards' as const };
      gone = away;
      const moves = [box.animate({ transform: away ? 'translateY(100%)' : 'none' }, how)];
      if (away) {
        const scrim = box.closest<HTMLElement>('.sheet-scrim');
        moves.push(
          scrim
            ? scrim.animate({ backgroundColor: 'transparent' }, how)
            : box.animate({ opacity: 0 }, { ...how, pseudoElement: '::backdrop' }),
        );
      }
      await Promise.allSettled(moves.map((each) => each.finished));
      // It closes before the next picture of the page. One that does not close now stands in its place again.
      if (away) flushSync(() => close.current?.());
      gone = false;
      box.style.removeProperty('transform');
      for (const each of moves) each.cancel();
    };
    box.addEventListener('touchstart', start, { passive: true });
    box.addEventListener('touchmove', move, { passive: false });
    box.addEventListener('touchend', end);
    box.addEventListener('touchcancel', end);
    return () => {
      box.removeEventListener('touchstart', start);
      box.removeEventListener('touchmove', move);
      box.removeEventListener('touchend', end);
      box.removeEventListener('touchcancel', end);
      box.style.removeProperty('animation');
      // To another page it goes with the page it was on.
      const open = !(box instanceof HTMLDialogElement) || box.open;
      if (!gone && open && window.location.pathname === page) slideAway(box);
    };
  }, []);

  return sheet ? <span ref={grip} className="sheet-grip" aria-hidden="true" /> : null;
}

// The box of a menu: under its button, or a sheet in the phone app.
export function MenuBox({
  id,
  className = '',
  onClose,
  children,
}: {
  id: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const [sheet] = useState(showsSheets);
  const scrim = useRef<HTMLDivElement>(null);
  // A finger that opened the menu by holding, and is lifted beside it, does not close it.
  const pressed = useRef(false);
  useLayoutEffect(() => scrim.current?.showPopover?.(), []);
  const menu = (
    <div id={id} role="menu" className={`menu ${className}`}>
      <SheetGrip onClose={onClose} />
      {children}
    </div>
  );
  if (!sheet) return menu;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: beside the menu, a tap closes it; Escape does too.
    <div
      ref={scrim}
      popover="manual"
      className="sheet-scrim"
      onPointerDown={(event) => {
        pressed.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && pressed.current) onClose();
      }}
    >
      {menu}
    </div>
  );
}
