import type { ToolCall } from '@app/contracts';
import { describe, expect, it } from 'vitest';
import { replyPieces } from './reply-pieces';

const call = (id: string, offset: number): ToolCall => ({
  id,
  name: 'remember',
  offset,
  status: 'done',
  summary: 'Saved',
});

describe('replyPieces', () => {
  it('puts each call between the text before it and the text after it', () => {
    expect(replyPieces('Sure. Done!', [call('a', 5)])).toEqual([
      { kind: 'text', text: 'Sure.' },
      { kind: 'tools', calls: [call('a', 5)] },
      { kind: 'text', text: ' Done!' },
    ]);
  });

  it('keeps calls at the same place together, and calls before any text first', () => {
    expect(replyPieces('Saved both.', [call('a', 0), call('b', 0)])).toEqual([
      { kind: 'tools', calls: [call('a', 0), call('b', 0)] },
      { kind: 'text', text: 'Saved both.' },
    ]);
    expect(replyPieces('', [])).toEqual([]);
    expect(replyPieces('Hi', [])).toEqual([{ kind: 'text', text: 'Hi' }]);
  });
});
