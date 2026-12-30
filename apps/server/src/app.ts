import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FILE_MAX_BYTES } from '@app/contracts';
import { untranslated } from '@app/text';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyInstance } from 'fastify';
import { ModelCatalogService } from './ai/model-catalog';
import { AnalyticsService } from './analytics/analytics.service';
import { AppModule } from './app.module';
import { type Auth, authHeaders } from './auth';
import { compressJson } from './compress';
import type { Config } from './config';
import type { Db } from './db';
import { PayloadTooLargeException, UnsupportedMediaTypeException } from './errors';
import { addressOf } from './files/download-links';
import { UPLOAD_PATH } from './files/files.controller';
import { PluginCatalogService } from './plugins/catalog';
import { ManagedService } from './plugins/managed.service';
import { ManagedRevocations } from './plugins/managed-revocations';
import { ManagedTools } from './plugins/managed-tools';
import { QuietExceptionFilter } from './quiet-errors';
import { DirectService } from './remote/direct.service';
import { RemoteAccessService } from './remote/remote.service';
import { acceptHooks, RoutineHooks } from './routines/hooks';
import { RoutineScheduler } from './routines/scheduler';
import { SettingsStore } from './settings/settings-store';
import { AUTH } from './tokens';
import { UpdatesService } from './updates/updates.service';
import { serveWeb } from './web';

// Better Auth works on Web Requests. Inside its scope every body stays raw bytes for Better Auth to read.
async function mountAuth(fastify: FastifyInstance, auth: Auth, origin: string) {
  await fastify.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));
    scope.all('/api/auth/*', async (request, reply) => {
      const { pathname, search } = new URL(request.url, origin);
      // The admin plugin's routes (impersonation among them) are not offered to the apps, and the one-time code of a
      // phone's approval is the server's own (phones/sign-ins.controller.ts).
      if (pathname.startsWith('/api/auth/admin/') || /^\/api\/auth\/two-factor\/(send|verify)-otp/.test(pathname))
        return reply.status(404).send({ statusCode: 404, ...untranslated('Not found') });
      const url = new URL(pathname + search, origin);
      const headers = authHeaders(request);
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

// A file for Files comes as the request itself, which its route reads to the disk. A recording comes as its bytes, read
// up to FILE_MAX_BYTES and a little more. Any other address refuses an octet-stream body before reading any of it.
function acceptUploads(fastify: FastifyInstance) {
  const limit = FILE_MAX_BYTES + 64 * 1024;
  fastify.addContentTypeParser('application/octet-stream', (request, payload, done) => {
    const address = request.url.split('?')[0] ?? '';
    if (UPLOAD_PATH.test(address)) return done(null, payload);
    if (address !== '/api/dictation')
      return done(new UnsupportedMediaTypeException(untranslated('This address takes no file')), undefined);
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
      size > limit ? end(new PayloadTooLargeException('files.tooLarge')) : end(null, Buffer.concat(chunks, size)),
    );
    payload.on('close', () => size > limit && end(new PayloadTooLargeException('files.tooLarge')));
    payload.on('error', (error) => end(error));
  });
}

export async function createApp(config: Config, db: Db): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter({ trustProxy: true, bodyLimit: 1024 * 1024, rewriteUrl: addressOf });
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
  app.get(DirectService).accept(fastify, () => remote.trustedOrigins());
  acceptUploads(fastify);
  await acceptHooks(fastify, () => app.get(RoutineHooks));
  compressJson(fastify);
  await mountAuth(fastify, app.get<Auth>(AUTH), config.PUBLIC_URL);
  const webDir = config.WEB_DIR ?? join(import.meta.dirname, '../../web/dist');
  if (existsSync(join(webDir, 'index.html'))) await serveWeb(fastify, webDir);
  await app.get(SettingsStore).ensure(config.SERVER_NAME);
  await remote.start();
  if (config.MODEL_CATALOG !== 'off') await app.get(ModelCatalogService).start(config.MODEL_CATALOG_SOURCE);
  await app.get(PluginCatalogService).start();
  app.get(ManagedTools).start();
  app.get(ManagedService).start();
  app.get(ManagedRevocations).start();
  await app.get(UpdatesService).start();
  app.get(AnalyticsService).start();
  app.enableShutdownHooks();
  await app.init();
  // The reply service has launched the shared durable runtime.
  void app.get(RoutineScheduler).start();
  return app;
}
