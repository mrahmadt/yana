import { describe, expect, it } from 'vitest';
import { defaultKite, KITES } from './index';

describe('kites', () => {
  it('has the 34 brand kites without the logo diamonds', () => {
    expect(KITES).toHaveLength(34);
    expect(KITES).not.toContain('diamond-saffron');
    expect(KITES).not.toContain('diamond-red');
  });

  it('picks the same default kite as the brand kit', () => {
    expect(defaultKite('assistant-1')).toBe('sled-red');
    expect(defaultKite('assistant-2')).toBe('rokkaku-meadow');
    expect(defaultKite('x')).toBe('sled-cloud');
  });
});
