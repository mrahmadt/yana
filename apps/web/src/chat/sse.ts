// One block of a server-sent event stream: what came between two blank lines.
export type SseBlock = { event?: string; data?: string };

// Reads a text/event-stream as it arrives, in chunks that may end anywhere. It keeps a line and a block that have not
// ended until the rest comes. CRLF, LF and CR all end a line; a line that starts with a colon is a comment. Ported from
// the archive (`apps/web/src/features/chat/sse.ts`), without the id and retry fields, which Yana does not use.
export class SseParser {
  private buffer = '';
  private event: string | undefined;
  private data: string[] = [];

  push(text: string): SseBlock[] {
    this.buffer += text;
    const blocks: SseBlock[] = [];
    let start = 0;
    for (let i = 0; i < this.buffer.length; i++) {
      const char = this.buffer[i];
      if (char !== '\n' && char !== '\r') continue;
      // The LF of a CRLF may be in the next chunk.
      if (char === '\r' && i + 1 === this.buffer.length) break;
      const line = this.buffer.slice(start, i);
      if (char === '\r' && this.buffer[i + 1] === '\n') i++;
      start = i + 1;
      const block = this.line(line);
      if (block) blocks.push(block);
    }
    this.buffer = this.buffer.slice(start);
    return blocks;
  }

  private line(line: string): SseBlock | undefined {
    if (line === '') {
      const block = { event: this.event, data: this.data.length > 0 ? this.data.join('\n') : undefined };
      this.event = undefined;
      this.data = [];
      return block.event !== undefined || block.data !== undefined ? block : undefined;
    }
    if (line.startsWith(':')) return undefined;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') this.data.push(value);
    else if (field === 'event') this.event = value;
    return undefined;
  }
}
