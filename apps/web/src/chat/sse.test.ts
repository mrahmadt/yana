import { describe, expect, it } from 'vitest';
import { SseParser } from './sse';

describe('SseParser', () => {
  it('reads the data of events that arrive in pieces, with any line ending', () => {
    const parser = new SseParser();
    expect(parser.push('id: 1\ndata: {"a"')).toEqual([]);
    expect(parser.push(':1}\n\n: a comment\n\ndata: one\r')).toEqual(['{"a":1}']);
    expect(parser.push('\ndata:two\r\n\r\nevent: ping\n\n')).toEqual(['one\ntwo']);
  });
});
