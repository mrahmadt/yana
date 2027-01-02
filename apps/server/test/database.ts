import { once } from 'node:events';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type pg from 'pg';
import { createDb } from '../src/db';

// A disposable PostgreSQL. Its data is thrown away, so neither creating it nor a commit waits for the disk, which takes
// seconds on a busy machine.
export async function startDatabase(attempts = 5): Promise<StartedPostgreSqlContainer> {
  try {
    return await new PostgreSqlContainer('pgvector/pgvector:0.8.7-pg18-trixie')
      .withEnvironment({ POSTGRES_INITDB_ARGS: '--no-sync' })
      .withCommand(['postgres', '-c', 'fsync=off'])
      // The usual check has 1 second. On a busy machine Docker cuts it off, and PostgreSQL, which takes what is left of
      // it for a crash of its own, then ends every connection.
      .withHealthCheck({
        test: ['CMD', 'pg_isready', '--host', 'localhost', '--username', 'test', '--dbname', 'test'],
        interval: 250,
        timeout: 60_000,
        retries: 1000,
      })
      .withStartupTimeout(240_000)
      .start();
  } catch (error) {
    // Rootless Docker picks a port without seeing the ones that other programs on the machine hold. It picks another
    // one the next time.
    if (attempts > 1 && String(error).includes('address already in use')) return startDatabase(attempts - 1);
    throw error;
  }
}

// Yana's connections to it. `stop` closes them and then stops the database: `pool.end()` returns before they are closed,
// and one that is still open as PostgreSQL stops gets an error that nothing handles, which fails the whole run.
export function openDatabase(container: StartedPostgreSqlContainer) {
  const { db, pool } = createDb(container.getConnectionUri());
  const open = new Set<pg.PoolClient>();
  pool.on('connect', (client) => open.add(client));
  pool.on('remove', (client) => open.delete(client));
  const stop = async () => {
    await pool.end();
    while (open.size > 0) await once(pool, 'remove');
    await container.stop();
  };
  return { db, pool, stop };
}
