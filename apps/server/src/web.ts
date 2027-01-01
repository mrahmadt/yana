import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { untranslated } from '@app/text';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

// A script, style or font in assets/, or its .br or .gz copy; or a picture. Only such files can be kept for long.
const ASSET = /^assets\/[^/]+\.((js|css|ttf)(\.br|\.gz)?|png)$/;

// The files that the web build wrote with the hash of their content in the name (built-assets.json). A build
// without a readable list keeps nothing for long.
function builtAssets(dir: string) {
  try {
    const list: unknown = JSON.parse(readFileSync(join(dir, 'built-assets.json'), 'utf8'));
    if (!Array.isArray(list)) return new Set<string>();
    return new Set(list.filter((name): name is string => typeof name === 'string' && ASSET.test(name)));
  } catch {
    return new Set<string>();
  }
}

// Serves the built web app, and its index page for every other address that is not the API.
// A hashed build file never changes, so browsers keep it for a year and shared caches for a day; the page and every
// other file are checked again on each visit, so an update shows at once.
export async function serveWeb(fastify: FastifyInstance, dir: string) {
  const built = builtAssets(dir);
  await fastify.register(fastifyStatic, {
    root: dir,
    wildcard: false,
    preCompressed: true,
    cacheControl: false,
    setHeaders: (reply, path) => {
      const keep = built.has(relative(dir, path));
      reply.header('cache-control', keep ? 'public, max-age=31536000, s-maxage=86400, immutable' : 'no-cache');
      // A plugin's view in a frame cannot move its frame to another site, which would carry off what it was given.
      if (relative(dir, path) === 'index.html') reply.header('content-security-policy', "frame-src 'self'");
    },
  });
  fastify.get('/*', (request, reply) => {
    if (request.url.startsWith('/api/'))
      return reply.status(404).send({ statusCode: 404, ...untranslated('Not found') });
    return reply.sendFile('index.html');
  });
}
