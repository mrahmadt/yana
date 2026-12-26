// When the lock asks again (lock-screen.tsx): after the app was behind the others this long.
export const AWAY_MS = 60_000;

export type Phase = 'active' | 'background' | string;

// Follows the app between front and back. `left`: when it went behind the others; null while it is in front. Only
// `background` counts: `inactive` is also Face ID's own question, or a call that rings.
export function follow(left: number | null, phase: Phase, now: number): { left: number | null; lock: boolean } {
  if (phase === 'background') return { left: left ?? now, lock: false };
  if (phase !== 'active') return { left, lock: false };
  return { left: null, lock: left !== null && now - left >= AWAY_MS };
}
