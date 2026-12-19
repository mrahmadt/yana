import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { type Db, schema } from '../db';

// Run now, timer starts and webhook starts need the same connection for the run row and its queue entry.
export async function runTransaction<T>(db: Db, work: (tx: Db, client: pg.PoolClient) => Promise<T>) {
  const pool = (db as unknown as { $client: pg.Pool }).$client;
  const client = await pool.connect();
  try {
    return await drizzle(client, { schema }).transaction((tx) => work(tx, client));
  } finally {
    client.release();
  }
}
