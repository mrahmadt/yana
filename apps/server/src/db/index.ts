import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Logger } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { kindOf } from '../quiet-errors';
import * as schema from './schema';

export { schema };
export type Db = NodePgDatabase<typeof schema>;

const logger = new Logger('Database');

export function createDb(url: string): { db: Db; pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  // PostgreSQL ends its connections as it restarts. Without these, that error ends the server too: of a connection that
  // waits in the pool, and of one in use between two queries, whose next query then fails. The pool makes new ones.
  pool.on('error', (error) => logger.warn(`A database connection ended: ${kindOf(error)}`));
  pool.on('connect', (client) => client.on('error', () => {}));
  return { db: drizzle(pool, { schema }), pool };
}

const MIGRATIONS = fileURLToPath(new URL('../../drizzle', import.meta.url));

// How many migrations this version has.
export async function migrationCount(): Promise<number> {
  const journal = JSON.parse(await readFile(join(MIGRATIONS, 'meta/_journal.json'), 'utf8')) as { entries: unknown[] };
  return journal.entries.length;
}

export async function migrateDb(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS });
}
