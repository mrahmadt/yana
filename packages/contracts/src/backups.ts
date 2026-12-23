import { z } from 'zod';

// Backups of the server: Settings, This server, Backups.

// space: the backup folder is full; folder: Yana cannot write there; interrupted: Yana stopped during the backup.
export type BackupFailure = 'space' | 'folder' | 'interrupted' | 'failed';
// What is being copied now.
export type BackupPart = 'database' | 'files';

export type BackupView = {
  // The name of its folder.
  id: string;
  createdAt: string;
  // The admin who made it.
  by: string | null;
  bytes: number;
};

export type BackupsView = {
  on: boolean;
  keep: number;
  // `path`: on the server's machine. `ready`: Yana can write there.
  folder: { path: string; freeBytes: number | null; ready: boolean };
  // Folders of backups that Yana neither lists nor deletes: of another recovery key, or incomplete.
  others: number;
  running: { startedAt: string; by: string | null; part: BackupPart } | null;
  // Why the last backup failed; gone after the next good one.
  failure: { at: string; reason: BackupFailure } | null;
  // Newest first.
  backups: BackupView[];
};

export const BACKUPS_KEEP_MAX = 60;
export const BackupSettingsSchema = z.object({ keep: z.number().int().min(1).max(BACKUPS_KEEP_MAX) });
export type BackupSettings = z.output<typeof BackupSettingsSchema>;

export type RecoveryKey = { key: string };
