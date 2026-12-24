import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// A stand-in for Electron's Notification: tests make it say click, close or failed.
const made: FakeNotification[] = [];
class FakeNotification extends EventEmitter {
  closed = false;
  constructor(readonly options: { title: string; icon?: unknown }) {
    super();
    made.push(this);
  }
  static isSupported = () => true;
  show() {}
  close() {
    this.closed = true;
  }
}
vi.mock('electron', () => ({
  Notification: FakeNotification,
  nativeImage: { createFromDataURL: (url: string) => ({ url }) },
}));

const { closeNotes, showNote } = await import('./notes');
const note = (tag: string, title = 'Nora replied') => ({ title, body: 'Done.', tag, silent: true });

describe('showNote', () => {
  beforeEach(() => {
    closeNotes();
    made.length = 0;
  });

  it('answers true on a click, even when the window coming forward clears the notifications', async () => {
    const answer = showNote(note('yana-a'), closeNotes);
    made[0]?.emit('click');
    await expect(answer).resolves.toBe(true);
  });

  it('answers false when a newer one of the same assistant replaces it, or it fails', async () => {
    const first = showNote(note('yana-a'), () => {});
    const second = showNote(note('yana-a', 'Nora needs you'), () => {});
    await expect(first).resolves.toBe(false);
    expect(made[0]?.closed).toBe(true);
    made[1]?.emit('failed', {}, 'not allowed');
    await expect(second).resolves.toBe(false);
  });

  it('keeps one that faded into the system list, until the person dismisses it', async () => {
    let settled = false;
    const answer = showNote(note('yana-a'), () => {}).then((clicked) => {
      settled = true;
      return clicked;
    });
    made[0]?.emit('close', { reason: 'timedOut' });
    await Promise.resolve();
    expect(settled).toBe(false);
    made[0]?.emit('close', { reason: 'userCanceled' });
    await expect(answer).resolves.toBe(false);
  });

  it('shows the assistant’s picture when there is one', () => {
    void showNote({ ...note('yana-a'), icon: 'data:image/png;base64,AAAA' }, () => {});
    void showNote(note('yana-b'), () => {});
    expect(made[0]?.options.icon).toEqual({ url: 'data:image/png;base64,AAAA' });
    expect(made[1]?.options).not.toHaveProperty('icon');
  });

  it('clears every notification when Yana comes to the front', async () => {
    const a = showNote(note('yana-a'), () => {});
    const b = showNote(note('yana-b'), () => {});
    closeNotes();
    await expect(Promise.all([a, b])).resolves.toEqual([false, false]);
    expect(made.every((n) => n.closed)).toBe(true);
  });
});
