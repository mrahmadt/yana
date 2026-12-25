import type { SpaceFileView } from '@app/contracts';
import { describe, expect, it } from 'vitest';
import { matchingFiles } from './space-files';

const file = (id: string, more: Partial<SpaceFileView>): SpaceFileView => ({
  id,
  name: `${id}.txt`,
  kind: 'text',
  size: 1,
  createdAt: '2026-12-25T10:00:00.000Z',
  folder: null,
  description: null,
  lastUsedAt: null,
  assistantId: 'nora',
  groupId: null,
  ...more,
});
const files = [
  file('Invoice March', { description: 'From Zain, 230 SAR' }),
  file('عقد الإيجار', { folder: 'Home' }),
  file('plan', { assistantId: null, groupId: 'trip' }),
];
const found = (search: string, owner: string | null = null) =>
  matchingFiles(files, owner, search, (each) => (each.groupId ? 'Trip to Abha' : 'Nora')).map((each) => each.id);

describe('the files of a space', () => {
  it('finds every word in the name, the description, the folder or the owner, in any case and order', () => {
    expect(found('')).toHaveLength(3);
    expect(found(' zain  invoice ')).toEqual(['Invoice March']);
    expect(found('الإيجار')).toEqual(['عقد الإيجار']);
    expect(found('home nora')).toEqual(['عقد الإيجار']);
    expect(found('abha')).toEqual(['plan']);
    expect(found('invoice abha')).toEqual([]);
  });

  it('shows one owner', () => {
    expect(found('', 'trip')).toEqual(['plan']);
    expect(found('plan', 'nora')).toEqual([]);
  });
});
