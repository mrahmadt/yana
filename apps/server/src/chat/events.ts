import { randomUUID } from 'node:crypto';
import type { ChatEvent } from '@app/contracts';
import {
  type BeforeApplicationShutdown,
  type CallHandler,
  type ExecutionContext,
  Inject,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import type { Db } from '../db';
import type { AuthedRequest } from '../guards';
import { DB } from '../tokens';

type Listener = { next(event: ChatEvent): void; end(): void };

// What the open pages of each signed-in person are told as it happens. It lives in memory: Yana is one server process.
// No event history is retained. A page that cannot prove it missed nothing reloads on connection.
@Injectable()
export class ChatEvents implements BeforeApplicationShutdown {
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly revisions = new Map<string, string>();
  private snapshot?: string;

  constructor(@Inject(DB) private readonly db: Db) {}

  // Compare database visibility before a read and after subscribing. The whole snapshot includes
  // transactions already in progress. Unrelated commits can cause an extra refresh, which is safe.
  // Each person gets an opaque ID; a server restart also makes all previous IDs obsolete.
  async revision(userId: string) {
    const result = await this.db
      .execute<{ snapshot: string }>(sql`select pg_current_snapshot()::text as snapshot`)
      .catch(() => undefined);
    const snapshot = result?.rows[0]?.snapshot;
    if (!snapshot) return undefined;
    if (snapshot !== this.snapshot) {
      this.revisions.clear();
      this.snapshot = snapshot;
    }
    const revision = this.revisions.get(userId) ?? randomUUID();
    this.revisions.set(userId, revision);
    return revision;
  }

  publish(userId: string, event: ChatEvent): void {
    // Text and tool updates can reach the page before they are written to the database.
    this.revisions.delete(userId);
    for (const listener of this.listeners.get(userId) ?? []) listener.next(event);
  }

  // Returns the function that stops listening.
  subscribe(userId: string, listener: Listener): () => void {
    const set = this.listeners.get(userId) ?? new Set<Listener>();
    this.listeners.set(userId, set);
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0 && this.listeners.get(userId) === set) this.listeners.delete(userId);
    };
  }

  // The open streams end, so that the server can close.
  beforeApplicationShutdown(): void {
    for (const set of [...this.listeners.values()]) for (const listener of [...set]) listener.end();
  }
}

// Runs after the sign-in guard and before any part of the snapshot is read. A client without
// revision support keeps the original response and pays for no additional database query.
@Injectable()
export class ChatSnapshot implements NestInterceptor {
  constructor(@Inject(ChatEvents) private readonly events: ChatEvents) {}

  async intercept(context: ExecutionContext, next: CallHandler) {
    const http = context.switchToHttp();
    const request = http.getRequest<AuthedRequest>();
    if (request.user && request.headers['chat-revision'] === '1') {
      const reply = http.getResponse<FastifyReply>();
      reply.header('cache-control', 'private, no-store');
      const revision = await this.events.revision(request.user.id);
      if (revision) reply.header('chat-revision', revision);
    }
    return next.handle();
  }
}
