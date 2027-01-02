import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { openDatabase, startDatabase } from './database';

// As PostgreSQL restarts, it ends each connection with the same error as pg_terminate_backend. One that nothing handles
// would end the server, and here it fails the run.
let database: ReturnType<typeof openDatabase>;
beforeAll(async () => {
  database = openDatabase(await startDatabase());
});
afterAll(() => database?.stop());

const endOthers = () =>
  database.pool.query(
    `select pg_terminate_backend(pid) from pg_stat_activity
      where datname = current_database() and backend_type = 'client backend' and pid <> pg_backend_pid()`,
  );

it('goes on with new connections when PostgreSQL ends the idle ones', async () => {
  const { pool } = database;
  await Promise.all([1, 2, 3].map(() => pool.query('select pg_sleep(0.1)')));
  expect(pool.idleCount).toBe(3);
  await endOthers();
  await vi.waitFor(() => expect(pool.totalCount).toBe(1));
  const answers = await Promise.all([1, 2, 3].map(() => pool.query('select 1 as one')));
  expect(answers.map(({ rows }) => rows)).toEqual([[{ one: 1 }], [{ one: 1 }], [{ one: 1 }]]);
});

it('fails only the transaction whose connection PostgreSQL ends between two queries', async () => {
  const { pool } = database;
  const client = await pool.connect();
  const ended = new Promise((resolve) => client.once('end', resolve));
  await client.query('begin');
  await endOthers();
  await ended;
  await expect(client.query('select 1')).rejects.toThrow();
  client.release();
  expect((await pool.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
});
