import type { ReplyMark } from '@app/contracts';
import { describe, expect, it } from 'vitest';
import { newsOf, preview } from './news';

const mark = (status: ReplyMark['status'], extra: Partial<ReplyMark> = {}): ReplyMark => ({
  id: 'm1',
  seq: 4,
  attempt: 1,
  status,
  ...extra,
});

describe('newsOf', () => {
  it('tells a reply that finished, or failed, while this page watched it', () => {
    expect(newsOf(mark('streaming'), mark('complete'))).toBe('replied');
    expect(newsOf(mark('streaming', { needsYou: true }), mark('complete'))).toBe('replied');
    expect(newsOf(mark('streaming'), mark('failed'))).toBe('couldnt-finish');
  });
  it('tells when an assistant starts to need the person', () => {
    expect(newsOf(mark('streaming'), mark('streaming', { needsYou: true }))).toBe('needs-you');
    expect(newsOf(null, mark('streaming', { needsYou: true }))).toBe('needs-you');
  });
  it('stays quiet otherwise', () => {
    expect(newsOf(null, mark('complete'))).toBeNull();
    expect(newsOf(mark('complete'), mark('complete'))).toBeNull();
    expect(newsOf(mark('streaming'), mark('streaming'))).toBeNull();
    expect(newsOf(mark('streaming', { needsYou: true }), mark('streaming', { needsYou: true }))).toBeNull();
    expect(newsOf(mark('streaming'), mark('stopped'))).toBeNull();
    // Another reply, or another try of it, finishing: this page did not see it being written.
    expect(newsOf(mark('streaming'), mark('complete', { id: 'm2' }))).toBeNull();
    expect(newsOf(mark('streaming'), mark('complete', { attempt: 2 }))).toBeNull();
    expect(newsOf(mark('streaming'), null)).toBeNull();
  });
});

describe('preview', () => {
  it('gives the start of a reply as plain words', () => {
    expect(preview('## Plan\n\n- **Buy** milk\n- See [the list](https://example.com)')).toBe(
      'Plan Buy milk See the list',
    );
    expect(preview('```js\ncode()\n```\nDone.')).toBe('Done.');
    expect(preview('a'.repeat(200), 10)).toBe('aaaaaaaaa…');
  });
});
