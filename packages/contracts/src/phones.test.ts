import { describe, expect, it } from 'vitest';
import type { ReplyMark, ToolCall } from './chat';
import { newsOf, preview, requestOf } from './phones';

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
    expect(preview('1. It will be -5 °C, a well-known _cold_ day: 2026-12-21')).toBe(
      'It will be -5 °C, a well-known cold day: 2026-12-21',
    );
    expect(preview('Set `MAX_RETRY_COUNT` at https://example.com/a-b_c when x > 3')).toBe(
      'Set MAX_RETRY_COUNT at https://example.com/a-b_c when x > 3',
    );
    expect(preview('| a | b |\n|---|---|\n| 1 | 2 |')).toBe('a b 1 2');
    expect(preview('#اليوم_الوطني _مهم_')).toBe('#اليوم_الوطني مهم');
    expect(preview(`${'a'.repeat(8)}😀😀😀`, 10)).toBe('aaaaaaaa😀…');
  });
});

describe('requestOf', () => {
  const waiting = (approval: Partial<NonNullable<ToolCall['approval']>>): ToolCall => ({
    id: 'c1',
    name: 'mail__send',
    offset: 0,
    status: 'waiting',
    summary: '',
    approval: { id: 'a1', action: 'send an email', ...approval },
  });

  it('gives a request whole, with what it would send', () => {
    expect(requestOf([waiting({ detail: '{"to":"mira@example.com","copies":2}', always: true })])).toEqual({
      id: 'a1',
      text: 'Send an email\nto: mira@example.com\ncopies: 2',
    });
    expect(requestOf([waiting({ detail: 'rm *_old_*.txt', vaultUse: 'run' })])?.text).toBe(
      'Send an email\nrm *_old_*.txt',
    );
  });

  it('leaves to Yana what does not fit, and what needs more than yes or no', () => {
    expect(requestOf([waiting({ detail: 'x'.repeat(230) })])).toBeNull();
    expect(requestOf([waiting({ detail: '🎉'.repeat(120) })])).toBeNull();
    expect(requestOf([waiting({ detail: '1\n2\n3\n4\n5\n6' })])).toBeNull();
    expect(requestOf([waiting({ codeAsk: { host: 'example.com' } })])).toBeNull();
    expect(requestOf([waiting({ cardAsk: { host: 'example.com', reason: '', cvc: false } })])).toBeNull();
    expect(requestOf([waiting({ needsYou: true })])).toBeNull();
    expect(requestOf([waiting({ placeAsk: { name: 'Home' } })])).toBeNull();
    expect(requestOf([waiting({ unsure: true })])).toBeNull();
    expect(requestOf([waiting({ again: true })])).toBeNull();
    expect(requestOf([waiting({}), waiting({ id: 'a2' })])).toBeNull();
    expect(requestOf([{ ...waiting({}), status: 'done' }])).toBeNull();
  });
});
