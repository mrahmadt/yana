import { afterEach, expect, it, vi } from 'vitest';
import { browserShares } from './share';

afterEach(() => vi.unstubAllGlobals());

it('offers Share only where the browser really shares the file', () => {
  const as = (userAgent: string, canShare?: () => boolean) => {
    vi.stubGlobal('navigator', { userAgent, canShare });
    return ['Photo.JPG', 'Budget.xlsx'].map(browserShares);
  };
  const yes = () => true;
  expect(as('Version/26.0 Mobile/15E148 Safari/604.1', yes)).toEqual([true, true]);
  // Chrome says yes to every file and then refuses most.
  expect(as('Mozilla/5.0 Chrome/150.0.0.0 Mobile Safari/537.36', yes)).toEqual([true, false]);
  expect(as('Mozilla/5.0 Chrome/150.0.0.0 Electron/43.0.0 Safari/537.36', yes)).toEqual([false, false]);
  // A page without https.
  expect(as('Version/26.0 Mobile/15E148 Safari/604.1')).toEqual([false, false]);
});
