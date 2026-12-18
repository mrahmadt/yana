import { describe, expect, it } from 'vitest';
import { afterRefusal, type Draft, draftOf, emptyDraft, keepDraft } from './drafts';

const file = { id: 'f1', name: 'car-policy.txt', kind: 'text' as const };
const sent: Draft = { text: 'When does it end?', attached: { name: file.name, file } };

describe('afterRefusal', () => {
  it('brings back the words and the file of the refused send together', () => {
    expect(afterRefusal(emptyDraft, sent)).toEqual(sent);
  });

  it('keeps what was typed meanwhile, without the old file', () => {
    const now: Draft = { text: 'Something else', attached: null };
    expect(afterRefusal(now, sent)).toBe(now);
  });

  it('keeps a file attached meanwhile, also while it uploads, without the old words', () => {
    const now: Draft = { text: '', attached: { name: 'other.txt', file: null } };
    expect(afterRefusal(now, sent)).toBe(now);
  });
});

describe('keepDraft', () => {
  it('keeps each assistant’s box, and forgets an empty one', () => {
    keepDraft('a1', sent);
    keepDraft('a2', { text: 'hello', attached: null });
    expect(draftOf('a1')).toEqual(sent);
    expect(draftOf('a2').text).toBe('hello');
    keepDraft('a1', emptyDraft);
    expect(draftOf('a1')).toBe(emptyDraft);
  });

  it('does not keep a file that is still uploading', () => {
    keepDraft('a3', { text: 'x', attached: { name: 'big.txt', file: null } });
    expect(draftOf('a3')).toEqual({ text: 'x', attached: null });
  });
});
