// Two fingers enlarge the picture of a computer and move it; one finger is still the mouse. What is done
// here is kept from noVNC, which would send it to the computer.

type Point = { x: number; y: number };
type Size = { width: number; height: number };
// `x` and `y`: how far the middle of the picture is from the middle of the stage.
export type Zoom = Point & { scale: number };
// Two fingers: the point between them, seen from the middle of the stage, and how far apart they are.
export type Fingers = Point & { apart: number };

const LARGEST = 5;
// From here on two fingers do something; noVNC waits longer.
const START_PX = 12;
const between = (low: number, value: number, high: number) => Math.min(high, Math.max(low, value));

// What was under the fingers stays under them.
export function pinched(from: Zoom, was: Fingers, now: Fingers): Zoom {
  const scale = between(1, (from.scale * now.apart) / Math.max(1, was.apart), LARGEST);
  const grown = scale / from.scale;
  return { scale, x: now.x - (was.x - from.x) * grown, y: now.y - (was.y - from.y) * grown };
}

// Never past the picture's edge, and in the middle where the whole picture fits. `picture`: its size at scale 1.
export function kept(zoom: Zoom, picture: Size, stage: Size): Zoom {
  const room = (length: number, seen: number) => Math.max(0, (length * zoom.scale - seen) / 2);
  const x = room(picture.width, stage.width);
  const y = room(picture.height, stage.height);
  return { scale: zoom.scale, x: between(-x, zoom.x, x), y: between(-y, zoom.y, y) };
}

// `stage` shows a part of the picture; `.screen-view` in it has the size of the whole picture at scale 1.
export function zoomable(stage: HTMLElement) {
  const view = stage.querySelector<HTMLElement>('.screen-view');
  const picture = stage.querySelector<HTMLElement>('.screen-picture');
  if (!view || !picture) return null;
  let wanted: Zoom = { scale: 1, x: 0, y: 0 };
  let shown = wanted;
  let first: Fingers | null = null;
  // What two fingers do, until the next touch: zoom and move the picture, or scroll and click on the computer.
  let use: 'zoom' | 'computer' | null = null;
  // A gesture that noVNC has begun, such as a drag with one finger, is left to end.
  let mouse = false;
  let start: { zoom: Zoom; fingers: Fingers } | null = null;
  // Where the person pressed last, on the picture at scale 1.
  let pressed: Point = { x: 0, y: 0 };
  let heldAt = 0;

  const size = (): Size => {
    const canvas = picture.querySelector('canvas');
    const shape = canvas?.width && canvas.height ? canvas.width / canvas.height : 1.6;
    const width = Math.min(view.clientWidth, view.clientHeight * shape);
    return { width, height: width / shape };
  };
  const seen = (): Size => ({ width: stage.clientWidth, height: stage.clientHeight });
  const fromMiddle = (at: { clientX: number; clientY: number }): Point => {
    const box = stage.getBoundingClientRect();
    return { x: at.clientX - box.left - box.width / 2, y: at.clientY - box.top - box.height / 2 };
  };
  // The size itself changes, not a transform: noVNC then draws the picture for it and finds the mouse's place.
  const show = () => {
    shown = kept(wanted, size(), seen());
    picture.style.inlineSize = `${shown.scale * 100}%`;
    picture.style.blockSize = `${shown.scale * 100}%`;
    picture.style.transform = `translate(calc(-50% + ${shown.x}px), calc(-50% + ${shown.y}px))`;
  };
  // Whether a part of the picture is out of view.
  const hidden = () => {
    const [whole, part] = [size(), seen()];
    return whole.width * shown.scale > part.width + 1 || whole.height * shown.scale > part.height + 1;
  };

  const touched = ({ type, touches, changedTouches }: TouchEvent) => {
    const [one, two] = touches;
    // Not when they are lifted: a short pinch is a click for noVNC, which it tells only then.
    if (type === 'touchstart' && touches.length === changedTouches.length) use = null;
    if (!one || !two) {
      first = null;
      start = null;
      return;
    }
    const [a, b] = [fromMiddle(one), fromMiddle(two)];
    const now = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.hypot(a.x - b.x, a.y - b.y) };
    first ??= now;
    if (!use) {
      const spread = Math.abs(now.apart - first.apart);
      const moved = Math.hypot(now.x - first.x, now.y - first.y);
      if (Math.max(spread, moved) < START_PX) return;
      use = !mouse && (spread > moved || hidden()) ? 'zoom' : 'computer';
    }
    if (use !== 'zoom') return;
    start ??= { zoom: shown, fingers: now };
    wanted = pinched(start.zoom, start.fingers, now);
    show();
    // Past an edge, the way back is at once.
    if (shown.x !== wanted.x || shown.y !== wanted.y) start = { zoom: shown, fingers: now };
    wanted = shown;
  };
  const gesture = (event: Event) => {
    // Safari has events of its own with these names.
    if (!(event instanceof CustomEvent)) return;
    if (use === 'zoom') event.stopPropagation();
    else mouse = event.type !== 'gestureend';
  };
  const press = (event: PointerEvent) => {
    const at = fromMiddle(event);
    pressed = { x: (at.x - shown.x) / shown.scale, y: (at.y - shown.y) / shown.scale };
  };
  const letGo = () => {
    view.style.removeProperty('--fit');
    show();
  };

  const touches = ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const;
  const gestures = ['gesturestart', 'gesturemove', 'gestureend'];
  for (const name of touches) stage.addEventListener(name, touched, { capture: true, passive: true });
  for (const name of gestures) stage.addEventListener(name, gesture, true);
  stage.addEventListener('pointerdown', press, true);
  const resized = new ResizeObserver(() => {
    // The phone was turned: the size from before says nothing.
    if (heldAt && window.innerWidth !== heldAt) {
      heldAt = 0;
      letGo();
    } else show();
  });
  resized.observe(stage);
  resized.observe(view);

  return {
    // A phone's keyboard comes up and leaves little room: the picture keeps its size (`--fit`, in full screen), and the
    // place that was pressed last stays in view.
    hold: () => {
      view.style.setProperty('--fit', `${view.clientWidth}px`);
      heldAt = window.innerWidth;
      wanted = { scale: shown.scale, x: -pressed.x * shown.scale, y: -pressed.y * shown.scale };
      show();
    },
    release: () => {
      heldAt = 0;
      letGo();
    },
    stop: () => {
      for (const name of touches) stage.removeEventListener(name, touched, true);
      for (const name of gestures) stage.removeEventListener(name, gesture, true);
      stage.removeEventListener('pointerdown', press, true);
      resized.disconnect();
    },
  };
}
