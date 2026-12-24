import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { FastifyInstance } from 'fastify';

const brotli = promisify(brotliCompress);
const zip = promisify(gzip);

// Below this, the answer gains less than it costs.
const MIN_LENGTH = 1024;

// The coding that a client takes, Brotli first. `q=0` refuses one.
function codingFor(accept: string): 'br' | 'gzip' | undefined {
  const taken = accept
    .toLowerCase()
    .split(',')
    .filter((part) => !/;\s*q=0(\.0*)?\s*$/.test(part))
    .map((part) => part.split(';')[0]?.trim());
  return (['br', 'gzip'] as const).find((coding) => taken.includes(coding));
}

// Compresses long JSON answers, as a chat's messages: they leave through the home's uplink, and Yana Cloud counts them.
// Files, pages and event streams are not sent as text here, so they pass as they are.
export function compressJson(fastify: FastifyInstance) {
  fastify.addHook('onSend', async (request, reply, payload) => {
    if (typeof payload !== 'string' || payload.length < MIN_LENGTH || reply.hasHeader('content-encoding'))
      return payload;
    if (!/^application\/json\b/i.test(String(reply.getHeader('content-type') ?? ''))) return payload;
    const vary = reply.getHeader('vary');
    reply.header('vary', vary ? `${vary}, accept-encoding` : 'accept-encoding');
    const coding = codingFor(String(request.headers['accept-encoding'] ?? ''));
    if (!coding) return payload;
    const packed =
      coding === 'br' ? await brotli(payload, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }) : await zip(payload);
    reply.header('content-encoding', coding);
    reply.removeHeader('content-length');
    return packed;
  });
}
