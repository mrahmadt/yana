import type { WindowPlace } from './settings';

type Area = { x: number; y: number; width: number; height: number };

export const MIN_WIDTH = 400;
export const MIN_HEIGHT = 500;

// Where to open the window: where it was, when its top strip (where it is dragged from) is still on a screen, made to
// fit that screen (it may be smaller now); else nowhere in particular, and the system centers it.
export function placeWindow(saved: WindowPlace | null, screens: Area[]): WindowPlace | null {
  if (!saved || saved.width < MIN_WIDTH || saved.height < MIN_HEIGHT) return null;
  const area = screens.find((screen) => {
    const across = Math.min(saved.x + saved.width, screen.x + screen.width) - Math.max(saved.x, screen.x);
    return across >= 100 && saved.y >= screen.y && saved.y < screen.y + screen.height;
  });
  if (!area) return null;
  const width = Math.min(saved.width, area.width);
  const height = Math.min(saved.height, area.height);
  const x = Math.min(Math.max(saved.x, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(saved.y, area.y), area.y + area.height - height);
  return { ...saved, x, y, width, height };
}
