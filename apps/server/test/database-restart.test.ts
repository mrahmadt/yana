import type { Socket } from 'node:net';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { openDatabase, startDatabase } from './database';

// As PostgreSQL restarts, it ends each connection with the same error as pg_terminate_backend. One that nothing handles
// would end the server, and here it fails the run.
let database: ReturnType<typeof openDatabase>;
beforeAll(async () => {
  database = openDatabase(await startDatabase());
});
afterAll(() => database?.stop());

it('goes on with new connections when PostgreSQL ends the idle ones', async () => {
  const { pool } = database;
  await Promise.all([1, 2, 3].map(() => pool.query('select pg_sleep(0.1)')));
  expect(pool.idleCount).toBe(3);
  await pool.query(
    `select pg_terminate_backend(pid) from pg_stat_activity
      where datname = current_database() and backend_type = 'client backend' and pid <> pg_backend_pid()`,
  );
  await vi.waitFor(() => expect(pool.totalCount).toBe(1));
  const answers = await Promise.all([1, 2, 3].map(() => pool.query('select 1 as one')));
  expect(answers.map(({ rows }) => rows)).toEqual([[{ one: 1 }], [{ one: 1 }], [{ one: 1 }]]);
});

it('fails only the transaction whose connection PostgreSQL ends between two queries', async () => {
  const { db, pool } = database;
  const held = new Promise<pg.PoolClient>((resolve) => pool.once('acquire', resolve));
  let next: Promise<unknown> | undefined;
  const work = db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
    const client = await held;
    const ended = new Promise<void>((resolve) => client.once('end', resolve));
    await pool.query('select pg_terminate_backend($1)', [rows[0]?.pid]);
    await ended;
    // Drizzle runs a query each time it is awaited: as a promise, once.
    next = Promise.resolve(tx.execute(sql`select 1`));
    await next;
  });
  await expect(work).rejects.toThrow();
  await expect(next).rejects.toThrow();
  expect((await pool.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
});

it('gives the connection back when a transaction cannot begin', async () => {
  const { db, pool } = database;
  for (let at = 0; at < 10; at++) {
    // The connection is cut as the transaction takes it.
    pool.once('acquire', (client) => {
      (client as unknown as { connection: { stream: Socket } }).connection.stream.destroy();
    });
    await expect(db.transaction(async () => {})).rejects.toThrow();
  }
  expect(pool.totalCount).toBe(pool.idleCount);
  expect((await pool.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
});

it('does not use a connection again that could not begin a transaction', async () => {
  const { db, pool } = database;
  const used: pg.PoolClient[] = [];
  const note = (client: pg.PoolClient) => used.push(client);
  pool.on('acquire', note);
  try {
    // `begin` is refused while the connection still looks open, as when PostgreSQL's last word comes before it closes.
    const begin = db.transaction(async () => {}, { isolationLevel: 'wrong' as 'serializable' });
    await expect(begin).rejects.toThrow();
    await db.transaction(async () => {});
  } finally {
    pool.off('acquire', note);
  }
  expect(used).toHaveLength(2);
  expect(used[1]).not.toBe(used[0]);
});
