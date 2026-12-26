import { sql } from 'drizzle-orm';
import type { Db } from '../db';

const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = { linux: 'Linux', darwin: 'macOS', win32: 'Windows' };
const PROCESSORS: Partial<Record<NodeJS.Architecture, string>> = { x64: 'x86-64', arm64: 'ARM64' };

// What this server runs on. In a container that is the container's system.
export const system = () => ({
  os: SYSTEMS[process.platform] ?? process.platform,
  processor: PROCESSORS[process.arch] ?? process.arch,
});

// "PostgreSQL 18.1", without the name of its package that follows the number.
export async function databaseVersion(db: Db): Promise<string> {
  const { rows } = await db.execute<{ server_version: string }>(sql`show server_version`);
  return `PostgreSQL ${rows[0]?.server_version.split(' ')[0] ?? ''}`.trim();
}
