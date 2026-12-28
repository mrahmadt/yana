import { z } from 'zod';
import type { Language } from './languages';

// Updates of Yana: Settings, This server, Updates.

export const InstallUpdateSchema = z.object({ version: z.string().max(40) });

export type NewVersion = {
  version: string;
  publishedAt: string;
  // The release notes, in Markdown.
  notes: string;
  // Its computers' image is another one: the computers of this server are made again.
  computers: boolean;
  // Its firewall rules are others, and this server uses them: the update needs sudo on the server machine.
  rules: boolean;
};

// The RESULT words of scripts/updater/update.sh, and `start`: its container did not start. `failed`: the earlier
// version was not put back yet.
export const UPDATE_RESULTS = [
  'updated',
  'back',
  'failed',
  'source',
  'version',
  'busy',
  'restore',
  'space',
  'database',
  'download',
  'unfinished',
  'start',
] as const;
export type UpdateResult = (typeof UPDATE_RESULTS)[number];

// running: also while Yana is off. unknown: the computer service does not tell, as just after it was replaced.
// stopped: its updater was stopped before it ended.
export type UpdateRun =
  | { state: 'running'; version: string }
  | { state: 'ended'; version: string; result: UpdateResult }
  | { state: 'stopped'; version: string }
  | { state: 'unknown' };

export type UpdatesView = {
  // The installed one.
  version: string;
  // How the new version is installed: with the Install button, or why only with a command on the server machine.
  // source: Yana is built from its source, updated with git. computers: the computer service, which installs it, is off
  // or does not answer. rules: this update needs sudo.
  install: 'button' | 'source' | 'computers' | 'rules';
  // UPDATE_CHECK=off in .env: nothing is checked.
  off: boolean;
  // The last check that worked.
  checkedAt: string | null;
  // The last check did not work.
  failed: boolean;
  // Null when the installed version is the newest one known.
  newer: NewVersion | null;
  // Until when the mark in the menus is hidden.
  remindAt: string | null;
  // The update that runs, or the last one until an admin closes its message.
  run: UpdateRun | null;
};

export type UpdatesAttention = { attention: boolean };

// A security problem that a newer version solves, as Yana Cloud tells it: for admins, on every page.
export type SecurityNoticeView = {
  id: string;
  fixedIn: string;
  installed: string;
  // Plain text, by language.
  message: Record<Language, string>;
};

export const NoticeLaterSchema = z.object({ id: z.uuid() });
