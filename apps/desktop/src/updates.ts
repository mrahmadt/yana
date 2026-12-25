import { text } from './text';

// Updates of Yana Desktop: looks for a new version at the start and once a day, and installs it only when the person
// says so. What touches Electron comes in as `shell` (updater.ts), so that this can be tested alone.

const DAY_MS = 24 * 60 * 60 * 1000;
// A computer that sleeps stops the clock, so the time is looked at more often than once a day.
const LOOK_MS = 60 * 60 * 1000;

type Question = { message: string; detail?: string; buttons: string[] };

export type UpdateShell = {
  version: string;
  // The newer version, or null when there is none.
  check: () => Promise<string | null>;
  // Ends when the new version is ready to be installed; it is then installed when the app quits.
  download: () => Promise<void>;
  // Quits, installs and starts the new version.
  restart: () => void;
  // The number of the button. Escape gives the last one.
  ask: (question: Question) => Promise<number>;
  // Whether the person can see the window; else a question waits until they open it.
  visible: () => boolean;
  showWindow: () => void;
  openNotes: (version: string) => void;
  remindAt: () => string | null;
  setRemindAt: (time: string) => void;
  // The menu item changed.
  changed: () => void;
};

export type UpdateItem = { label: string; enabled: boolean; click: () => void };

const withVersion = (key: string, version: string) => text(key).replaceAll('{{version}}', version);

export function createUpdates(shell: UpdateShell) {
  let state: 'idle' | 'found' | 'downloading' | 'ready' = 'idle';
  let found = '';
  let checkedAt = 0;
  let asking = false;
  let checkingByHand = false;
  // A question or a message that the person has not seen yet, because the window was hidden.
  let waiting: (() => Promise<void>) | null = null;

  function set(next: typeof state): void {
    state = next;
    shell.changed();
  }

  // One question at a time, and only over a window that the person sees.
  async function show(what: () => Promise<void>): Promise<void> {
    // The same offer again, from the next day's check while the first one is still open.
    if (asking && what === offer) return;
    if (asking || !shell.visible()) {
      waiting = what;
      return;
    }
    asking = true;
    waiting = null;
    try {
      await what();
    } finally {
      asking = false;
    }
    if (waiting) await show(waiting);
  }

  const tell = (message: string, detail: string) =>
    show(async () => {
      await shell.ask({ message, detail, buttons: [text('desktop.updates.ok')] });
    });

  async function offer(): Promise<void> {
    for (;;) {
      const answer = await shell.ask({
        message: withVersion('desktop.updates.available', found),
        detail: withVersion('desktop.updates.installed', shell.version),
        buttons: [text('desktop.updates.update'), text('desktop.updates.notes'), text('desktop.updates.later')],
      });
      if (answer === 0) void download();
      if (answer === 2) shell.setRemindAt(new Date(Date.now() + 7 * DAY_MS).toISOString());
      if (answer !== 1) return;
      shell.openNotes(found);
    }
  }

  async function offerRestart(): Promise<void> {
    const answer = await shell.ask({
      message: withVersion('desktop.updates.ready', found),
      detail: text('desktop.updates.readyText'),
      buttons: [text('desktop.updates.restart'), text('desktop.updates.notNow')],
    });
    if (answer === 0) shell.restart();
  }

  async function download(): Promise<void> {
    if (state !== 'found') return;
    set('downloading');
    try {
      await shell.download();
    } catch (error) {
      console.warn('The update was not downloaded', error);
      set('found');
      await tell(withVersion('desktop.updates.notDownloaded', found), text('desktop.updates.notDownloadedText'));
      return;
    }
    set('ready');
    await show(offerRestart);
  }

  async function check(byHand: boolean): Promise<void> {
    checkedAt = Date.now();
    let newer: string | null;
    try {
      newer = await shell.check();
    } catch (error) {
      console.warn('Could not look for a new version', error);
      // Such as a start at login before the network is up: tried again at the next look, not a day later.
      if (!byHand) checkedAt = 0;
      if (byHand) await tell(text('desktop.updates.failed'), text('desktop.updates.failedText'));
      return;
    }
    // Another check may have been answered meanwhile.
    if (state === 'downloading' || state === 'ready') return;
    found = newer ?? '';
    set(newer ? 'found' : 'idle');
    const remindAt = shell.remindAt();
    if (newer && (byHand || !remindAt || Date.parse(remindAt) <= Date.now())) await show(offer);
    else if (!newer && byHand)
      await tell(text('desktop.updates.upToDate'), withVersion('desktop.updates.installed', shell.version));
  }

  // A second click while the first is being answered adds nothing.
  async function checkByHand(): Promise<void> {
    if (checkingByHand) return;
    checkingByHand = true;
    try {
      await check(true);
    } finally {
      checkingByHand = false;
    }
  }

  function tick(): void {
    if (state !== 'downloading' && state !== 'ready' && Date.now() - checkedAt >= DAY_MS) void check(false);
  }

  return {
    start(): void {
      tick();
      setInterval(tick, LOOK_MS).unref();
    },
    // The window was opened: what waited for the person is shown now.
    seen(): void {
      if (waiting) void show(waiting);
    },
    item(): UpdateItem {
      const click = (what: () => Promise<void>) => () => {
        shell.showWindow();
        void what();
      };
      if (state === 'downloading') return { label: text('desktop.updates.downloading'), enabled: false, click() {} };
      if (state === 'ready')
        return {
          label: withVersion('desktop.updates.restartItem', found),
          enabled: true,
          click: click(() => show(offerRestart)),
        };
      if (state === 'found')
        return {
          label: withVersion('desktop.updates.updateItem', found),
          enabled: true,
          click: click(() => show(offer)),
        };
      return { label: text('desktop.updates.checkItem'), enabled: true, click: click(checkByHand) };
    },
  };
}
