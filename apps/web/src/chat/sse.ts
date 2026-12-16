// Reads the data of a text/event-stream as it arrives, in chunks that may end anywhere: one text for each event, the
// lines of its data joined. It keeps a line and an event that have not ended until the rest comes. CRLF, LF and CR all
// end a line; a line that starts with a colon is a comment. Ported from the archive
// (`apps/web/src/features/chat/sse.ts`), without the event, id and retry fields, which Yana does not use.
export class SseParser {
  private buffer = '';
  private data: string[] = [];

  push(text: string): string[] {
    this.buffer += text;
    const events: string[] = [];
    let start = 0;
    for (let i = 0; i < this.buffer.length; i++) {
      const char = this.buffer[i];
      if (char !== '\n' && char !== '\r') continue;
      // The LF of a CRLF may be in the next chunk.
      if (char === '\r' && i + 1 === this.buffer.length) break;
      const line = this.buffer.slice(start, i);
      if (char === '\r' && this.buffer[i + 1] === '\n') i++;
      start = i + 1;
      if (line === '') {
        if (this.data.length > 0) events.push(this.data.join('\n'));
        this.data = [];
      } else if (line.startsWith('data:')) {
        this.data.push(line.slice(line[5] === ' ' ? 6 : 5));
      }
    }
    this.buffer = this.buffer.slice(start);
    return events;
  }
}
