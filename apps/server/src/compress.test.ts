import { Readable } from 'node:stream';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { compressJson } from './compress';

const long = { messages: Array.from({ length: 60 }, (_, n) => ({ n, text: 'Two teas, سلام and a cake.' })) };

async function ask(path: string, accept?: string) {
  const app = fastify();
  compressJson(app);
  app.get('/long', () => long);
  app.get('/short', () => ({ ok: true }));
  app.get('/varies', (_request, reply) => reply.header('vary', 'Origin').send(long));
  app.get('/text', (_request, reply) => reply.type('text/plain').send('a'.repeat(5000)));
  app.get('/file', (_request, reply) => reply.type('application/json').send(Buffer.from(JSON.stringify(long))));
  app.get('/feed', (_request, reply) => reply.type('text/event-stream').send(Readable.from(['data: 1\n\n'])));
  app.get('/packed', (_request, reply) => reply.header('content-encoding', 'x-own').send(JSON.stringify(long)));
  const response = await app.inject({ url: path, headers: accept === undefined ? {} : { 'accept-encoding': accept } });
  await app.close();
  return response;
}

describe('compressed JSON answers', () => {
  it.each([
    ['gzip, deflate, br, zstd', 'br'],
    ['gzip, deflate', 'gzip'],
    ['GZIP', 'gzip'],
    ['br;q=0, gzip;q=0.5', 'gzip'],
  ])('answers "%s" with %s, which opens to the same JSON', async (accept, coding) => {
    const response = await ask('/long', accept);
    expect(response.headers['content-encoding']).toBe(coding);
    expect(response.headers.vary).toBe('accept-encoding');
    expect(Number(response.headers['content-length'])).toBe(response.rawPayload.length);
    const opened = coding === 'br' ? brotliDecompressSync(response.rawPayload) : gunzipSync(response.rawPayload);
    expect(JSON.parse(opened.toString())).toEqual(long);
    expect(response.rawPayload.length).toBeLessThan(opened.length / 2);
  });

  it.each([undefined, 'identity', 'br;q=0', 'gzip; q=0.0, br;q=0', 'zstd'])(
    'leaves the answer as it is for "%s"',
    async (accept) => {
      const response = await ask('/long', accept);
      expect(response.headers['content-encoding']).toBeUndefined();
      expect(response.json()).toEqual(long);
      // A cache must not give this answer to a client that asks for another coding.
      expect(response.headers.vary).toBe('accept-encoding');
    },
  );

  it('keeps what an answer already varies by', async () => {
    expect((await ask('/varies', 'br')).headers.vary).toBe('Origin, accept-encoding');
  });

  it.each(['/short', '/text', '/file', '/feed'])('leaves %s alone', async (path) => {
    const response = await ask(path, 'br, gzip');
    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.headers.vary).toBeUndefined();
  });

  it('leaves an answer that is already encoded', async () => {
    expect((await ask('/packed', 'br')).headers['content-encoding']).toBe('x-own');
  });
});
