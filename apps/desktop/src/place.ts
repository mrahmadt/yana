import type { WindowPlace } from './settings';

type Area = { x: number; y: number; width: number; height: number };

export const MIN_WIDTH = 400;
export const MIN_HEIGHT = 500;

// Where to open the window: where it was, when enough of it is still on a screen (a screen may have been unplugged
// since); else nowhere in particular, and the system centers it.
export function placeWindow(saved: WindowPlace | null, screens: Area[]): WindowPlace | null {
  if (!saved || saved.width < MIN_WIDTH || saved.height < MIN_HEIGHT) return null;
  // The window's top strip, where it is dragged from, must be on a screen.
  const visible = screens.some((area) => {
    const across = Math.min(saved.x + saved.width, area.x + area.width) - Math.max(saved.x, area.x);
    const top = saved.y >= area.y && saved.y < area.y + area.height;
    return across >= 100 && top;
  });
  return visible ? saved : null;
}
