import { afterEach, expect, it, vi } from 'vitest';
import { browserShares } from './share';

afterEach(() => vi.unstubAllGlobals());

it('asks the browser with the name and the type of the file, and shares nothing where it cannot', () => {
  expect(browserShares({ name: 'a.pdf', kind: 'pdf' })).toBe(false);
  const asked: string[] = [];
  // As Chrome, which takes pictures and not Excel files.
  const canShare = ({ files }: { files: File[] }) => {
    asked.push(`${files[0]?.name} ${files[0]?.type}`);
    return files[0]?.type === 'image/jpeg';
  };
  vi.stubGlobal('navigator', { canShare });
  expect(browserShares({ name: 'Photo.JPG', kind: 'image' })).toBe(true);
  expect(browserShares({ name: 'Budget.xlsx', kind: 'excel' })).toBe(false);
  expect(asked).toEqual(['Photo.JPG image/jpeg', 'Budget.xlsx text/plain']);
});
