import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type pg from 'pg';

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

// Stops it once the pool's connections are closed. `pool.end()` returns before they are, and a connection that is still
// open as PostgreSQL stops gets an error that nothing handles, which fails the whole run.
export async function stopDatabase(pool: pg.Pool, container: StartedPostgreSqlContainer): Promise<void> {
  let open = pool.totalCount;
  const closed = new Promise<void>((resolve) => {
    if (open === 0) resolve();
    pool.on('remove', () => {
      open -= 1;
      if (open === 0) resolve();
    });
  });
  await pool.end();
  await closed;
  await container.stop();
}
