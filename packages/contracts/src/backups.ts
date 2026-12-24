import { z } from 'zod';

// Backups of the server: Settings, This server, Backups.

// space: the backup folder is full; folder: Yana cannot write there; interrupted: Yana stopped during the backup.
export type BackupFailure = 'space' | 'folder' | 'interrupted' | 'failed';
// What is being copied now.
export type BackupPart = 'database' | 'files' | 'computers';
// A restore of one computer: its present files are saved, the backup's are loaded beside them, then change places.
export type RestorePart = 'stop' | 'save' | 'load' | 'swap';
// A computer (by its assistant's name) or a space's shared folder (by the space's).
export type BackupFolder = { kind: 'home' | 'shared'; name: string };

// What a backup holds of one that still exists. `space` and `owner`: their names. `assistants`: who uses a shared folder.
export type BackupHeld = BackupFolder & {
  id: string;
  space: string;
  owner: string;
  assistants: string[];
  bytes: number;
};

export type BackupView = {
  // The name of its folder.
  id: string;
  createdAt: string;
  // The admin who made it; null for an automatic one.
  by: string | null;
  bytes: number;
  // How many computers it holds; null when they were left out.
  computers: number | null;
  // Only the state of one computer before it was restored.
  beforeRestore: boolean;
  folders: BackupHeld[];
  // What could not be copied, by its present name.
  skipped: BackupFolder[];
};

// When Yana makes a backup by itself. `weekday`: 0 is Sunday; `day`: of the month, to 28, so every month has it. Both are
// kept while another choice is in use.
export const BackupScheduleSchema = z.object({
  every: z.enum(['day', 'week', 'month']),
  weekday: z.number().int().min(0).max(6),
  day: z.number().int().min(1).max(28),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
});
export type BackupSchedule = z.output<typeof BackupScheduleSchema>;
// When backups are turned on.
export const FIRST_BACKUP_SCHEDULE: BackupSchedule = { every: 'day', weekday: 0, day: 1, time: '03:00' };

export type BackupsView = {
  on: boolean;
  keep: number;
  // Whether computers are copied too; null when this server has none.
  computers: boolean | null;
  // Null: only when an admin chooses Back up now.
  schedule: BackupSchedule | null;
  nextAt: string | null;
  // The server's, which the schedule follows.
  timeZone: string;
  // The last backup failed or is not complete.
  attention: boolean;
  // `path`: on the server's machine. `ready`: Yana can write there.
  folder: { path: string; freeBytes: number | null; ready: boolean };
  // Folders of backups that Yana neither lists nor deletes: of another recovery key, or incomplete.
  others: number;
  running: {
    startedAt: string;
    by: string | null;
    part: BackupPart;
    folder: (BackupFolder & { number: number; of: number }) | null;
    // Set: not a backup but the restore of this computer.
    restore: (BackupFolder & { part: RestorePart }) | null;
  } | null;
  // How the last restore of a computer ended, until an admin closes it. `from`: when the backup was made. `broken`: files
  // may be missing. `saved`: the state before it is in the list.
  restored:
    | (BackupFolder & {
        from: string;
        state: 'done' | 'failed' | 'broken';
        reason: BackupFailure | null;
        saved: boolean;
      })
    | null;
  // Why the last backup failed; gone after the next good one.
  failure: { at: string; reason: BackupFailure } | null;
  // Newest first.
  backups: BackupView[];
};

export const BACKUPS_KEEP_MAX = 60;
export const BackupSettingsSchema = z.object({
  keep: z.number().int().min(1).max(BACKUPS_KEEP_MAX),
  computers: z.boolean(),
  // Left out: stays as it is.
  schedule: BackupScheduleSchema.nullable().optional(),
});
export type BackupSettings = z.output<typeof BackupSettingsSchema>;

export const RestoreComputerSchema = z.object({ kind: z.enum(['home', 'shared']), id: z.uuid() });
export type RestoreComputer = z.output<typeof RestoreComputerSchema>;

export type BackupsAttention = { attention: boolean };

export type RecoveryKey = { key: string };
