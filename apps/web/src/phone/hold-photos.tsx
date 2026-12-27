import { type RefObject, useEffect, useRef, useState } from 'react';
import { type RecentPhoto, usePhone } from './bridge';
import { readShared } from './shared';
import { haptic } from './touch';

// In the iPhone app, holding the paperclip shows the newest photos above the message box. The finger slides to one
// without leaving the screen, and lifting it there attaches it; anywhere else it attaches nothing. A shortcut only: a
// tap on the paperclip opens the phone's own choice of files, which has every photo.

const HOLD_MS = 350;
const STILL_PX = 10;
// How far beside a photo still counts as on it.
const NEAR_PX = 6;

// A file that is still on the phone. It is read when its turn to upload comes.
export type LaterFile = { name: string; type: string; read: () => Promise<File> };

type Box = { left: number; right: number; top: number; bottom: number };

export function photoAt(boxes: Box[], x: number, y: number): number | null {
  const at = boxes.findIndex(
    ({ left, right, top, bottom }) =>
      x >= left - NEAR_PX && x <= right + NEAR_PX && y >= top - NEAR_PX && y <= bottom + NEAR_PX,
  );
  return at < 0 ? null : at;
}

export function useHoldPhotos(
  button: RefObject<HTMLButtonElement | null>,
  onChoose: (file: LaterFile) => void,
  // The phone does not let Yana see any photo.
  onDenied: () => void,
) {
  const phone = usePhone();
  const iphone = phone?.platform === 'ios' ? phone : undefined;
  const [photos, setPhotos] = useState<RecentPhoto[] | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const row = useRef<HTMLUListElement>(null);
  const now = useRef({ onChoose, onDenied });
  now.current = { onChoose, onDenied };

  useEffect(() => {
    const paperclip = button.current;
    if (!iphone || !paperclip) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let from = { x: 0, y: 0 };
    // The hold that is going on; an answer for an earlier one comes too late.
    let hold: { shown: RecentPhoto[]; over: number | null } | null = null;
    // The finger that is down has held: lifting it is not a tap, also when there was nothing to show.
    let held = false;

    const stop = () => {
      clearTimeout(timer);
      hold = null;
      setPhotos(null);
      setOver(null);
    };
    const begin = async () => {
      const mine: NonNullable<typeof hold> = { shown: [], over: null };
      hold = mine;
      held = true;
      haptic('medium');
      const answer = await iphone.call('recent-photos').catch(() => null);
      if (hold !== mine) return;
      // An older app does not know the question: then lifting the finger is a tap, as before.
      if (!answer) {
        held = false;
        return stop();
      }
      // The phone's question took the finger's place: the next hold shows the photos.
      if (answer.asked) return stop();
      if (!answer.allowed) {
        stop();
        now.current.onDenied();
        return;
      }
      // No photos, or none that Yana may see: lifting the finger opens the choice of files.
      if (answer.photos.length === 0) {
        held = false;
        return stop();
      }
      mine.shown = answer.photos;
      setPhotos(answer.photos);
    };
    const start = ({ touches }: TouchEvent) => {
      stop();
      held = false;
      const [touch] = touches;
      // A button that is off still feels fingers.
      if (!touch || touches.length > 1 || paperclip.disabled) return;
      from = { x: touch.clientX, y: touch.clientY };
      timer = setTimeout(() => void begin(), HOLD_MS);
    };
    const move = (event: TouchEvent) => {
      const [touch] = event.touches;
      if (!touch) return;
      if (!hold) {
        if (Math.hypot(touch.clientX - from.x, touch.clientY - from.y) > STILL_PX) clearTimeout(timer);
        return;
      }
      // Neither the page scrolls nor the side menu opens under this finger (app/menu-swipe.ts).
      event.preventDefault();
      event.stopPropagation();
      const boxes = [...(row.current?.children ?? [])].map((item) => item.getBoundingClientRect());
      const at = photoAt(boxes, touch.clientX, touch.clientY);
      if (at === hold.over) return;
      hold.over = at;
      setOver(at);
      if (at !== null) haptic('select');
    };
    const end = (event: TouchEvent) => {
      const done = hold;
      stop();
      if (held) event.preventDefault();
      const photo = done?.shown[done.over ?? -1];
      if (!photo) return;
      const file = { name: photo.name, type: 'image/jpeg' };
      now.current.onChoose({
        ...file,
        read: async () => readShared(file, await iphone.call('recent-photo', photo.id)),
      });
    };
    paperclip.addEventListener('touchstart', start, { passive: true });
    paperclip.addEventListener('touchmove', move, { passive: false });
    paperclip.addEventListener('touchend', end, { passive: false });
    paperclip.addEventListener('touchcancel', stop);
    return () => {
      stop();
      paperclip.removeEventListener('touchstart', start);
      paperclip.removeEventListener('touchmove', move);
      paperclip.removeEventListener('touchend', end);
      paperclip.removeEventListener('touchcancel', stop);
    };
  }, [iphone, button]);

  if (!photos?.length) return null;
  // Only a finger that is already down can use it: a screen reader has the paperclip's own choice.
  return (
    <ul ref={row} className="hold-photos" aria-hidden="true">
      {photos.map((photo, index) => (
        <li key={photo.id} className={index === over ? 'over' : undefined}>
          <img src={`data:image/jpeg;base64,${photo.picture}`} alt="" />
        </li>
      ))}
    </ul>
  );
}
