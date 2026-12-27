// Whether someone is at this screen. A page that is open is not proof: a computer left on would read every message, and
// the person's phone would stay silent.
const IDLE_MS = 2 * 60_000;

let usedAt = Date.now();
let pointer = '';
const listeners = new Set<() => void>();

export const inUse = () => document.visibilityState === 'visible' && Date.now() - usedAt < IDLE_MS;

// Calls `listener` when someone comes back to this screen.
export function onUse(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function used() {
  const away = !inUse();
  usedAt = Date.now();
  if (away && inUse()) for (const listener of listeners) listener();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  // Not `scroll`, which a growing reply causes too.
  for (const event of ['pointerdown', 'touchmove', 'wheel', 'keydown', 'focus'])
    window.addEventListener(event, used, { capture: true, passive: true });
  window.addEventListener(
    'pointermove',
    ({ screenX, screenY }) => {
      // Browsers also send this for a pointer at rest, when the page moves under it.
      const at = `${screenX},${screenY}`;
      if (at === pointer) return;
      pointer = at;
      used();
    },
    { capture: true, passive: true },
  );
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    // Shown again: someone opened it.
    usedAt = Date.now();
    for (const listener of listeners) listener();
  });
}
