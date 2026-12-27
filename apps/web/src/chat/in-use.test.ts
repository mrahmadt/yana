import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let page: EventTarget & { visibilityState: string };
let use: typeof import('./in-use');
const back = vi.fn();

const move = (screenX: number) =>
  window.dispatchEvent(Object.assign(new Event('pointermove'), { screenX, screenY: 5 }));

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  back.mockReset();
  page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', page);
  use = await import('./in-use');
  use.onUse(back);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('is in use when opened, until nobody has touched it for two minutes', () => {
  expect(use.inUse()).toBe(true);
  vi.advanceTimersByTime(119_000);
  window.dispatchEvent(new Event('keydown'));
  vi.advanceTimersByTime(119_000);
  expect(use.inUse()).toBe(true);
  expect(back).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1_000);
  expect(use.inUse()).toBe(false);
});

it('says once that someone came back', () => {
  vi.advanceTimersByTime(300_000);
  move(1);
  move(2);
  expect(use.inUse()).toBe(true);
  expect(back).toHaveBeenCalledTimes(1);
});

it('takes no page that moves under a resting pointer for a person', () => {
  move(1);
  vi.advanceTimersByTime(300_000);
  move(1);
  window.dispatchEvent(new Event('scroll'));
  expect(use.inUse()).toBe(false);
  expect(back).not.toHaveBeenCalled();
});

it('is not in use while hidden, and is again when shown', () => {
  page.visibilityState = 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
  expect(use.inUse()).toBe(false);
  vi.advanceTimersByTime(300_000);
  expect(back).not.toHaveBeenCalled();
  page.visibilityState = 'visible';
  page.dispatchEvent(new Event('visibilitychange'));
  expect(use.inUse()).toBe(true);
  expect(back).toHaveBeenCalledTimes(1);
});
