import { Duplex } from 'node:stream';
import { createWebSocketStream, type WebSocket } from 'ws';
import { z } from 'zod';

// A Yana server keeps a control WebSocket open to CONTROL_PATH with its credential. Each new channel uses a
// one-time ticket to open a data WebSocket to DATA_PATH and pipes HTTP/1.1 bytes to and from the local port.

export const TUNNEL_VERSION = 1;
export const CONTROL_PATH = '/v1/tunnel/control';
export const DATA_PATH = '/v1/tunnel/data';
export const MAX_DATA_CHUNK_BYTES = 65_536;
export const MAX_INSTALLATION_STREAMS = 32;
// The close code of a control connection that a newer one of the same installation replaced.
export const TUNNEL_REPLACED = 4001;
// The gateway can retain one channel this long after the last completed request.
export const TUNNEL_IDLE_MS = 6 * 60_000;

const ControlMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('hello'),
    version: z.literal(TUNNEL_VERSION),
    installationId: z.uuid(),
    publicUrl: z.url(),
  }),
  // 32 random bytes in base64url.
  z.strictObject({ type: z.literal('open'), ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }),
]);

export type ControlMessage = z.output<typeof ControlMessageSchema>;

export function parseControlMessage(text: string): ControlMessage | null {
  try {
    const parsed = ControlMessageSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// A byte stream over a data WebSocket, which must use maxPayload MAX_DATA_CHUNK_BYTES and no compression. `onBytes`
// is told the size of every chunk in either direction.
export function createTunnelByteStream(socket: WebSocket, onBytes?: (bytes: number) => void): Duplex {
  socket.binaryType = 'nodebuffer';
  const wire = createWebSocketStream(socket, { highWaterMark: MAX_DATA_CHUNK_BYTES });
  const stream = new Duplex({
    highWaterMark: MAX_DATA_CHUNK_BYTES,
    read() {
      wire.resume();
    },
    write(chunk: Buffer, _encoding, done) {
      // One WebSocket message at most MAX_DATA_CHUNK_BYTES at a time.
      const next = (offset: number, error?: Error | null) => {
        if (error || offset >= chunk.length) {
          done(error);
          return;
        }
        const end = Math.min(offset + MAX_DATA_CHUNK_BYTES, chunk.length);
        onBytes?.(end - offset);
        wire.write(chunk.subarray(offset, end), (writeError) => next(end, writeError));
      };
      next(0);
    },
    final(done) {
      wire.end(done);
    },
    destroy(error, done) {
      wire.destroy();
      done(error);
    },
  });
  const rejectText = (_data: unknown, isBinary: boolean) => {
    if (!isBinary) stream.destroy(new Error('Expected binary tunnel data'));
  };
  socket.prependListener('message', rejectText);
  wire.on('data', (chunk: Buffer) => {
    onBytes?.(chunk.length);
    if (!stream.push(chunk)) wire.pause();
  });
  wire.pause();
  wire.once('end', () => stream.push(null));
  wire.once('error', (error) => stream.destroy(error));
  stream.once('close', () => socket.off('message', rejectText));
  return stream;
}
