import { relative } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

// A file that Vite wrote to assets/ with the hash of its content in the name, or its .br or .gz copy.
const BUILT_ASSET = /^assets\/[^/]+-[\w-]{8}\.\w+(\.br|\.gz)?$/;

// Serves the built web app, and its index page for every other address that is not the API.
// A hashed build file never changes, so browsers keep it for a year and shared caches for a day; the page and every
// other file are checked again on each visit, so an update shows at once.
export async function serveWeb(fastify: FastifyInstance, dir: string) {
  await fastify.register(fastifyStatic, {
    root: dir,
    wildcard: false,
    preCompressed: true,
    cacheControl: false,
    setHeaders: (reply, path) => {
      const built = BUILT_ASSET.test(relative(dir, path));
      reply.header('cache-control', built ? 'public, max-age=31536000, s-maxage=86400, immutable' : 'no-cache');
    },
  });
  fastify.get('/*', (request, reply) => {
    if (request.url.startsWith('/api/')) return reply.status(404).send({ statusCode: 404, message: 'Not found' });
    return reply.sendFile('index.html');
  });
}
