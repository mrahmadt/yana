import { Notification } from 'electron';
import type { Note } from './rules';

// The system notifications Yana shows for its server's page. Kept here, or a notification that is garbage-collected
// no longer answers a click. One per tag: a newer one replaces the older.
const shown = new Map<string, { notification: Notification; done: (clicked: boolean) => void }>();

// Shows the notification; true when it is clicked (after `onClick`), false when it goes away or cannot be shown.
export function showNote(note: Note, onClick: () => void): Promise<boolean> {
  if (!Notification.isSupported()) return Promise.resolve(false);
  forget(note.tag);
  return new Promise((resolve) => {
    const notification = new Notification({ title: note.title, body: note.body, silent: note.silent });
    const done = (clicked: boolean) => {
      if (shown.get(note.tag)?.notification === notification) shown.delete(note.tag);
      resolve(clicked);
    };
    shown.set(note.tag, { notification, done });
    notification.on('click', () => {
      onClick();
      done(true);
    });
    notification.on('close', () => done(false));
    notification.on('failed', () => done(false));
    notification.show();
  });
}

// Removes every notification of Yana from the system's list: the person is looking at Yana now.
export function closeNotes(): void {
  for (const tag of [...shown.keys()]) forget(tag);
}

function forget(tag: string): void {
  const old = shown.get(tag);
  if (!old) return;
  shown.delete(tag);
  old.notification.close();
  old.done(false);
}
