import { Notification, nativeImage } from 'electron';
import type { Note } from './rules';

// The system notifications Yana shows for its server's page. Kept here, or a notification that is garbage-collected
// no longer answers a click. One per tag: a newer one replaces the older.
const shown = new Map<string, { notification: Notification; done: (clicked: boolean) => void }>();

// Shows the notification; true when it is clicked (then `onClick` runs), false when it goes away or cannot be shown.
export function showNote(note: Note, onClick: () => void): Promise<boolean> {
  if (!Notification.isSupported()) return Promise.resolve(false);
  forget(note.tag);
  return new Promise((resolve) => {
    const notification = new Notification({
      title: note.title,
      body: note.body,
      silent: note.silent,
      ...(note.icon && { icon: nativeImage.createFromDataURL(note.icon) }),
    });
    const done = (clicked: boolean) => {
      if (shown.get(note.tag)?.notification === notification) shown.delete(note.tag);
      resolve(clicked);
    };
    shown.set(note.tag, { notification, done });
    // Answered before the window comes forward: its focus closes Yana's notifications, which would answer false.
    notification.on('click', () => {
      done(true);
      onClick();
    });
    // On Windows a banner that fades into the Action Center also says close; it can still be clicked there. Only the
    // person dismissing it ends it.
    notification.on('close', (event) => {
      if (event.reason === 'userCanceled') done(false);
    });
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
