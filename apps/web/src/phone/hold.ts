import { type RefObject, useEffect, useRef } from 'react';
import { showsSheets } from './sheet';
import { haptic } from './touch';

const HOLD_MS = 450;
const STILL_PX = 10;

// In the phone app holding a reply opens its actions. `inside`: any part of the message.
export function useHold(inside: RefObject<HTMLElement | null>, onHold: () => void) {
  const now = useRef(onHold);
  now.current = onHold;
  useEffect(() => {
    const message = inside.current?.closest<HTMLElement>('.message');
    if (!message || !showsSheets()) return;
    message.dataset.hold = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let from = { x: 0, y: 0 };
    const stop = () => clearTimeout(timer);
    const start = ({ touches, target }: TouchEvent) => {
      stop();
      const [touch] = touches;
      // What has a use of its own keeps it, also when it is held: a link, a button, a picture.
      const own = 'a, button, input, textarea, select, summary, img, video, audio, dialog, .sheet-scrim';
      if (!touch || touches.length > 1 || 'selecting' in message.dataset || (target as Element).closest(own)) return;
      from = { x: touch.clientX, y: touch.clientY };
      timer = setTimeout(() => {
        haptic('medium');
        now.current();
      }, HOLD_MS);
    };
    const move = ({ touches: [touch] }: TouchEvent) => {
      if (touch && Math.hypot(touch.clientX - from.x, touch.clientY - from.y) > STILL_PX) stop();
    };
    message.addEventListener('touchstart', start, { passive: true });
    message.addEventListener('touchmove', move, { passive: true });
    message.addEventListener('touchend', stop);
    message.addEventListener('touchcancel', stop);
    return () => {
      stop();
      delete message.dataset.hold;
      message.removeEventListener('touchstart', start);
      message.removeEventListener('touchmove', move);
      message.removeEventListener('touchend', stop);
      message.removeEventListener('touchcancel', stop);
    };
  }, [inside]);
}

// Holding opens the actions and does not select words: this does, for the whole message, until a tap ends it.
export function selectText(message: HTMLElement) {
  message.dataset.selecting = '';
  getSelection()?.selectAllChildren(message);
  const ended = () => {
    if (!getSelection()?.isCollapsed) return;
    delete message.dataset.selecting;
    document.removeEventListener('selectionchange', ended);
  };
  document.addEventListener('selectionchange', ended);
}
