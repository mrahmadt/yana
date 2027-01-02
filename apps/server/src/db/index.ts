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
  // (Logged as an error, so that it goes to stderr: scripts read what the commands print.)
  pool.on('error', (error) => logger.error(`A database connection ended: ${kindOf(error)}`));
  const ofClient = new WeakMap<pg.PoolClient, Db>();
  pool.on('connect', (client) => {
    client.on('error', () => {});
    ofClient.set(client, drizzle(client, { schema }));
  });
  const db = drizzle(pool, { schema });
  // Drizzle keeps the connection for ever when `begin` fails, as it does on one that just ended. Ten of those, and every
  // query waits. Here the connection always goes back, and one that could not begin is closed, not used again.
  db.transaction = async (work, config) => {
    const client = await pool.connect();
    let begun = false;
    try {
      return await (ofClient.get(client) ?? drizzle(client, { schema })).transaction((tx) => {
        begun = true;
        return work(tx);
      }, config);
    } finally {
      client.release(!begun);
    }
  };
  return { db, pool };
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
