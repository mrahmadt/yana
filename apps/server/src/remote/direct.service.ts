import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { connect, type Socket } from 'node:net';
import { pipeline } from 'node:stream';
import { createServer, type Server, type TLSSocket } from 'node:tls';
import type { DirectAccess } from '@app/contracts';
import { untranslated } from '@app/text';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config';
import { noteError } from '../quiet-errors';
import { SettingsStore } from '../settings/settings-store';
import { CONFIG } from '../tokens';
import { createCertificate, createKey, fingerprint } from './certificate';

const KEY = 'direct.key';
const CERTIFICATE = 'direct.cert';
const TOKEN_MS = 12 * 60 * 60_000;
const TOKENS_MAX = 200;
const HANDSHAKE_MS = 10_000;

// The direct way at home: a second port with the server's own certificate, which passes each connection on to the
// normal port. The apps use it on the server's own network instead of Yana Cloud, and know the server by its key.
@Injectable()
export class DirectService implements OnApplicationShutdown {
  private readonly logger = new Logger('Direct');
  private server: Server | null = null;
  private key = '';
  // One change at a time: two that overlap would each open the port.
  private changing: Promise<void> = Promise.resolve();
  // The open connections, by the local port of their way to the normal port.
  private readonly connections = new Map<number, TLSSocket>();
  // The normal port's side of each of them. It may still hold unread requests once the connection has closed.
  private readonly matched = new WeakSet<Socket>();
  // What each token stands for: the cookies of the session that asked for it. The oldest is first.
  private readonly tokens = new Map<string, { cookie: string; expires: number }>();

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
  ) {}

  // Opens or closes the port. The connection at `replyPort` carries the request that closes it, so it may finish.
  set(on: boolean, replyPort?: number): Promise<void> {
    const next = this.changing.then(() => (on ? this.open() : this.close(replyPort)));
    this.changing = next.catch(() => {});
    return next;
  }

  // Only the actual socket tells that a request came the direct way, never a header.
  owns(socket: Socket): boolean {
    if (this.matched.has(socket)) return true;
    if (socket.remoteAddress !== '127.0.0.1' || !this.connections.has(socket.remotePort ?? 0)) return false;
    this.matched.add(socket);
    return true;
  }

  // The address, the key's fingerprint and the token for the session with these cookies.
  access(cookie: string): DirectAccess {
    if (!this.server?.listening) return { url: null };
    const { token, expires } = this.tokenFor(cookie);
    return {
      url: `https://${new URL(this.config.PUBLIC_URL).hostname}:${this.config.DIRECT_PUBLIC_PORT}`,
      key: fingerprint(this.key),
      token,
      expiresAt: new Date(expires).toISOString(),
    };
  }

  // The token that the session has while more than half its life is left, so that asking often does not push out the
  // token of another device. Else a new one.
  private tokenFor(cookie: string): { token: string; expires: number } {
    for (const [token, kept] of this.tokens)
      if (kept.cookie === cookie && kept.expires - Date.now() > TOKEN_MS / 2) return { token, expires: kept.expires };
    const token = randomBytes(32).toString('base64url');
    const expires = Date.now() + TOKEN_MS;
    this.tokens.set(token, { cookie, expires });
    for (const oldest of this.tokens.keys()) {
      if (this.tokens.size <= TOKENS_MAX) break;
      this.tokens.delete(oldest);
    }
    return { token, expires };
  }

  // The rules for a request that came the direct way. A request on the normal port passes as it is.
  accept(fastify: FastifyInstance, trustedOrigins: () => string[]) {
    fastify.addHook('onRequest', async (request, reply) => {
      if (!this.owns(request.raw.socket)) return;
      const { headers } = request.raw;
      const { origin } = headers;
      if (!origin || !trustedOrigins().includes(origin))
        return reply.status(403).send({ statusCode: 403, ...untranslated('This origin is not allowed') });
      // On the raw answer, so that errors and event streams have them too.
      reply.raw.setHeader('access-control-allow-origin', origin);
      reply.raw.setHeader('access-control-expose-headers', 'chat-revision, retry-after');
      reply.raw.setHeader('vary', 'origin');
      // The address of the route when there is one: an encoded letter in the request's own does not get past this.
      const address = request.routeOptions.url ?? request.url;
      if (!address.startsWith('/api/') || address.startsWith('/api/auth/'))
        return reply.status(404).send({ statusCode: 404, ...untranslated('Not found') });
      if (request.method === 'OPTIONS') {
        reply.raw.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE');
        const asked = headers['access-control-request-headers'];
        if (asked) reply.raw.setHeader('access-control-allow-headers', asked);
        reply.raw.setHeader('access-control-allow-private-network', 'true');
        reply.raw.setHeader('access-control-max-age', '600');
        return reply.status(204).send();
      }
      delete headers.cookie;
      const cookie = this.cookieOf(headers.authorization);
      if (cookie) headers.cookie = cookie;
      // The connection to this port was encrypted.
      headers['x-forwarded-proto'] = 'https';
    });
  }

  private cookieOf(authorization: string | undefined): string | undefined {
    const token = /^Bearer ([\w-]+)$/i.exec(authorization ?? '')?.[1];
    const found = token === undefined ? undefined : this.tokens.get(token);
    return found && found.expires > Date.now() ? found.cookie : undefined;
  }

  // Never fails: without this port the server and its Yana Cloud connection work as before.
  private async open() {
    if (this.server) return;
    try {
      await this.listen();
    } catch (error) {
      this.server = null;
      noteError('remote', error);
      this.logger.warn(`The direct way at home is off: ${error instanceof Error ? error.message : error}`);
    }
  }

  private async listen() {
    this.key = (await this.settings.secret(KEY)) ?? (await this.settings.addSecret(KEY, createKey()));
    const cert =
      (await this.settings.secret(CERTIFICATE)) ??
      (await this.settings.addSecret(CERTIFICATE, createCertificate(this.key)));
    const server = createServer({ key: this.key, cert, handshakeTimeout: HANDSHAKE_MS }, (client) => {
      // Its handshake ended after the port was closed.
      if (this.server !== server) return client.destroy();
      this.pass(client);
    });
    this.server = server;
    server.listen(this.config.DIRECT_PORT, '0.0.0.0');
    await once(server, 'listening');
    // Such as too many open files: without a listener it would end the whole server.
    server.on('error', (error) => this.logger.warn(`A direct connection failed: ${error.message}`));
  }

  private pass(client: TLSSocket) {
    const upstream = connect({ host: '127.0.0.1', port: this.config.PORT, noDelay: true });
    let port = 0;
    upstream.once('connect', () => {
      port = upstream.localPort ?? 0;
      this.connections.set(port, client);
    });
    upstream.once('close', () => this.connections.delete(port));
    client.setNoDelay(true);
    // Ends both sides when either one ends or fails.
    pipeline(client, upstream, client, () => {});
  }

  private close(replyPort?: number) {
    this.server?.close();
    this.server = null;
    this.tokens.clear();
    for (const [port, client] of this.connections) if (port !== replyPort) client.destroy();
  }

  async onApplicationShutdown() {
    await this.set(false);
  }
}
