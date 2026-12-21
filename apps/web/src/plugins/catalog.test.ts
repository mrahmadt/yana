import { describe, expect, it } from 'vitest';
import { catalog, matches } from './catalog';

describe('the sample catalog', () => {
  it('holds sample plugins with unique ids', () => {
    const ids = catalog.plugins.map((plugin) => plugin.id);
    expect(ids.length).toBeGreaterThanOrEqual(10);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('finds plugins by every word typed and by category', () => {
    const [first] = catalog.plugins;
    if (!first) throw new Error('No sample plugin');
    expect(matches(first, first.name.toUpperCase(), '')).toBe(true);
    expect(matches(first, `${first.name} zzzz`, '')).toBe(false);
    expect(matches(first, '', first.category)).toBe(true);
    expect(matches(first, '', 'No such category')).toBe(false);
  });
});
