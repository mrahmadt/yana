import type { ChatEvent } from '@app/contracts';
import { type BeforeApplicationShutdown, Injectable } from '@nestjs/common';

type Listener = { next(event: ChatEvent): void; end(): void };

// What the open pages of each signed-in person are told as it happens. It lives in memory: Yana is one server process.
// Nothing is kept for a page that is not listening; a page that connects again loads its chat again.
@Injectable()
export class ChatEvents implements BeforeApplicationShutdown {
  private readonly listeners = new Map<string, Set<Listener>>();

  publish(userId: string, event: ChatEvent): void {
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
