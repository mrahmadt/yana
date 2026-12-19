import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FILE_MAX_BYTES } from '@app/contracts';
import fastifyStatic from '@fastify/static';
import { PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyInstance } from 'fastify';
import { ModelCatalogService } from './ai/model-catalog';
import { AppModule } from './app.module';
import type { Auth } from './auth';
import type { Config } from './config';
import type { Db } from './db';
import { UPLOAD_PATH } from './files/files.controller';
import { QuietExceptionFilter } from './quiet-errors';
import { RemoteAccessService } from './remote/remote.service';
import { acceptHooks, RoutineHooks } from './routines/hooks';
import { RoutineScheduler } from './routines/scheduler';
import { SettingsStore } from './settings/settings-store';
import { AUTH } from './tokens';

// Better Auth works on Web Requests. Inside its scope every body stays raw bytes for Better Auth to read.
async function mountAuth(fastify: FastifyInstance, auth: Auth, origin: string) {
  await fastify.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));
    scope.all('/api/auth/*', async (request, reply) => {
      const { pathname, search } = new URL(request.url, origin);
      // The admin plugin's routes (impersonation among them) are not offered to the apps.
      if (pathname.startsWith('/api/auth/admin/'))
        return reply.status(404).send({ statusCode: 404, message: 'Not found' });
      const url = new URL(pathname + search, origin);
      const headers = fromNodeHeaders(request.headers);
      // Rate limits are kept per client address.
      headers.set('x-forwarded-for', request.ip);
      const body = Buffer.isBuffer(request.body) && request.body.length > 0 ? request.body : undefined;
      const response = await auth.handler(new Request(url, { method: request.method, headers, body }));
      reply.status(response.status);
      for (const [name, value] of response.headers) {
        if (name !== 'content-length' && name !== 'set-cookie') reply.header(name, value);
      }
      const cookies = response.headers.getSetCookie();
      if (cookies.length > 0) reply.header('set-cookie', cookies);
      return reply.send(Buffer.from(await response.arrayBuffer()));
    });
  });
}

// A file's raw bytes, on the upload's address only, read up to FILE_MAX_BYTES and a little more (the service says
// "larger than 10 MB" past the limit). Any other address refuses an octet-stream body before reading any of it.
function acceptUploads(fastify: FastifyInstance) {
  const limit = FILE_MAX_BYTES + 64 * 1024;
  fastify.addContentTypeParser('application/octet-stream', (request, payload, done) => {
    if (!UPLOAD_PATH.test(request.url.split('?')[0] ?? ''))
      return done(new UnsupportedMediaTypeException('This address takes no file'), undefined);
    const chunks: Buffer[] = [];
    let size = 0;
    let ended = false;
    const end = (error: Error | null, body?: Buffer) => {
      if (ended) return;
      ended = true;
      done(error, body);
    };
    // Past the limit the rest is read and dropped, so the browser gets the answer; far past it the connection ends.
    payload.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit * 4) payload.destroy();
      else if (size <= limit) chunks.push(chunk);
    });
    payload.on('end', () =>
      size > limit
        ? end(new PayloadTooLargeException('This file is larger than 10 MB.'))
        : end(null, Buffer.concat(chunks, size)),
    );
    payload.on('close', () => size > limit && end(new PayloadTooLargeException('This file is larger than 10 MB.')));
    payload.on('error', (error) => end(error));
  });
}

// Serves the built web app, and its index page for every other address that is not the API.
async function serveWeb(fastify: FastifyInstance, dir: string) {
  await fastify.register(fastifyStatic, { root: dir, wildcard: false, preCompressed: true });
  fastify.get('/*', (request, reply) => {
    if (request.url.startsWith('/api/')) return reply.status(404).send({ statusCode: 404, message: 'Not found' });
    return reply.sendFile('index.html');
  });
}

export async function createApp(config: Config, db: Db): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter({ trustProxy: true, bodyLimit: 1024 * 1024 });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule.forRoot(config, db), adapter, {
    logger: ['warn', 'error', 'fatal'],
  });
  app.useGlobalFilters(new QuietExceptionFilter(app.getHttpAdapter()));
  const fastify = app.getHttpAdapter().getInstance();
  const remote = app.get(RemoteAccessService);
  // Node sets the HTTP idle timeout on response finish and resets it when the next request starts.
  fastify.addHook('onResponse', (request, reply, done) => {
    if (reply.raw.shouldKeepAlive) remote.keepTunnelAlive(request.raw.socket);
    done();
  });
  acceptUploads(fastify);
  await acceptHooks(fastify, () => app.get(RoutineHooks));
  await mountAuth(fastify, app.get<Auth>(AUTH), config.PUBLIC_URL);
  const webDir = config.WEB_DIR ?? join(import.meta.dirname, '../../web/dist');
  if (existsSync(join(webDir, 'index.html'))) await serveWeb(fastify, webDir);
  await app.get(SettingsStore).ensure(config.SERVER_NAME);
  await remote.start();
  if (config.MODEL_CATALOG !== 'off') await app.get(ModelCatalogService).start(config.MODEL_CATALOG_SOURCE);
  app.enableShutdownHooks();
  await app.init();
  // The reply service has launched the shared durable runtime.
  void app.get(RoutineScheduler).start();
  return app;
}
