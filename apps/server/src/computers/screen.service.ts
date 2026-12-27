import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { fromNodeHeaders } from 'better-auth/node';
import { createWebSocketStream, type WebSocket, WebSocketServer } from 'ws';
import type { Auth } from '../auth';
import { noteError } from '../quiet-errors';
import { DirectService } from '../remote/direct.service';
import { AUTH } from '../tokens';
import { ComputersService } from './computers.service';

export type ScreenMode = 'watch' | 'control';

const LINK_MS = 60_000;
export const SCREEN_PATH = '/api/screen';

type Link = { assistantId: string; userId: string; sessionId: string; mode: ScreenMode; expires: number };

// The person's view of an assistant's screen. The page asks for a link that works once, for 60 seconds, for its
// signed-in session; its WebSocket at /api/screen?link=… is then piped to the computer's VNC server through the
// computer service. Watching or control is the screen server's own rule: the page gets only the password of its mode.
@Injectable()
export class ScreenService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('Screen');
  private readonly links = new Map<string, Link>();
  private readonly sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 1 << 20 });
  // The one control connection of each computer.
  private readonly controls = new Map<string, WebSocket>();
  // Open views: each is pinged every 30 seconds, and one that did not answer the last ping is ended, so that a phone
  // that left the network does not keep control.
  private readonly alive = new Map<WebSocket, boolean>();
  private pinger: NodeJS.Timeout | null = null;

  constructor(
    @Inject(HttpAdapterHost) private readonly adapter: HttpAdapterHost,
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(ComputersService) private readonly computers: ComputersService,
    @Inject(DirectService) private readonly direct: DirectService,
  ) {}

  onApplicationBootstrap() {
    const server = this.adapter.httpAdapter?.getHttpServer() as import('node:http').Server | undefined;
    server?.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
      socket.on('error', () => socket.destroy());
      // No other upgrade is served here.
      if (!req.url?.startsWith(`${SCREEN_PATH}?`)) return socket.destroy();
      // The rules of the direct way are for requests, and an upgrade passes them by: the screen stays on Yana Cloud.
      if (this.direct.owns(socket)) return socket.destroy();
      void this.upgrade(req, socket, head).catch((error) => {
        noteError('computers', error);
        this.logger.warn(`Screen view failed: ${error instanceof Error ? error.message : error}`);
        socket.destroy();
      });
    });
    this.pinger = setInterval(() => {
      for (const [ws, answered] of this.alive) {
        if (!answered) {
          ws.terminate();
          continue;
        }
        this.alive.set(ws, false);
        ws.ping();
      }
    }, 30_000);
    this.pinger.unref();
  }

  beforeApplicationShutdown() {
    if (this.pinger) clearInterval(this.pinger);
    for (const ws of this.alive.keys()) ws.terminate();
  }

  // A link for the page, with the screen password of its mode. The computer must be running.
  async link(
    headers: IncomingMessage['headers'],
    userId: string,
    assistantId: string,
    mode: ScreenMode,
  ): Promise<{ link: string; password: string }> {
    const session = await this.auth.api.getSession({ headers: fromNodeHeaders(headers) });
    if (!session || session.user.id !== userId) throw new Error('Sign in to continue');
    const passwords = await this.computers.screenPasswords(assistantId);
    const now = Date.now();
    for (const [key, value] of this.links) if (value.expires < now) this.links.delete(key);
    const link = randomBytes(24).toString('base64url');
    this.links.set(link, { assistantId, userId, sessionId: session.session.id, mode, expires: now + LINK_MS });
    return { link, password: mode === 'control' ? passwords.control : passwords.watch };
  }

  private async upgrade(req: IncomingMessage, socket: Socket, head: Buffer) {
    const refuse = (status: number) => socket.end(`HTTP/1.1 ${status} Refused\r\nContent-Length: 0\r\n\r\n`);
    const token = new URL(req.url ?? '', 'http://x').searchParams.get('link') ?? '';
    const link = this.links.get(token);
    this.links.delete(token);
    if (!link || link.expires < Date.now()) return refuse(403);
    const session = await this.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session || session.session.id !== link.sessionId) return refuse(403);
    let upstream: Socket;
    try {
      upstream = await this.computers.screen(link.assistantId);
    } catch {
      return refuse(503);
    }
    // The page left while the screen opened.
    if (socket.destroyed) return upstream.destroy();
    // If the handshake never completes, the screen's stream goes too.
    let piped = false;
    socket.once('close', () => {
      if (!piped) upstream.destroy();
    });
    this.sockets.handleUpgrade(req, socket, head, (ws) => {
      piped = true;
      this.pipe(ws, upstream, link);
    });
  }

  private pipe(ws: WebSocket, upstream: Socket, link: Link) {
    const release = [this.computers.hold(link.assistantId)];
    if (link.mode === 'control') {
      // A newer control connection ends the older one.
      this.controls.get(link.assistantId)?.close(1000, 'Another view took control');
      this.controls.set(link.assistantId, ws);
      release.push(this.computers.takeControl(link.assistantId));
    }
    this.alive.set(ws, true);
    ws.on('pong', () => this.alive.set(ws, true));
    const stream = createWebSocketStream(ws);
    stream.pipe(upstream).pipe(stream);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      for (const each of release) each();
      this.alive.delete(ws);
      if (this.controls.get(link.assistantId) === ws) this.controls.delete(link.assistantId);
      upstream.destroy();
      stream.destroy();
    };
    ws.on('close', close);
    stream.on('error', close);
    upstream.on('close', close);
    upstream.on('error', close);
  }
}
