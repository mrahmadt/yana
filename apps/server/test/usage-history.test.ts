import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseModelCatalog } from '@app/ai';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { priceWaitingUsage } from '../src/ai/usage-history';
import { createDb, migrateDb } from '../src/db';

const MIGRATIONS = fileURLToPath(new URL('../drizzle', import.meta.url));
const VENDOR = {
  type: 'chat',
  limit: { context: 1000000 },
  capabilities: { reasoning: { supported: true, effort: ['low', 'high'] } },
};
const CATALOG = parseModelCatalog('models.dev', {
  openai: {
    models: { 'gpt-6.3-astra': { ...VENDOR, cost: { text: { input: { price: 8 }, output: { price: 40 } } } } },
  },
  anthropic: { models: { 'claude-opus-5-5': VENDOR } },
  google: { models: { 'gemini-4-neon': VENDOR } },
});

let container: StartedPostgreSqlContainer;
let db: ReturnType<typeof createDb>;
const query = (text: string, values: unknown[] = []) => db.pool.query(text, values);

// The migrations as they were before this step: the folder without its newest migration.
function before(): string {
  const dir = mkdtempSync(join(tmpdir(), 'yana-migrations-'));
  cpSync(MIGRATIONS, dir, { recursive: true });
  const journal = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8'));
  const last = journal.entries.findIndex((entry: { tag: string }) => entry.tag.endsWith('_usage_history'));
  journal.entries = journal.entries.slice(0, last);
  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
  return dir;
}

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:0.8.7-pg18-trixie').start();
  db = createDb(container.getConnectionUri());
  await migrate(db.db, { migrationsFolder: before() });
  for (const id of ['mia', 'omar'])
    await query(`insert into "user" (id, name, email) values ($1, $1, $1 || '@example.com')`, [id]);
  await query(`insert into spaces (id, user_id, name) values ('00000000-0000-4000-8000-000000000001', 'mia', 'Work')`);
  await query(
    `insert into assistants (id, user_id, space_id, name) values
     ('00000000-0000-4000-8000-0000000000a1', 'mia', '00000000-0000-4000-8000-000000000001', 'Nora')`,
  );
  await query(
    `insert into ai_connections (id, provider, label, credential) values
     ('00000000-0000-4000-8000-0000000000c1', 'chatgpt', 'ChatGPT', 'sealed')`,
  );
  // An embedding without its person, a draft without an assistant, a call whose connection is gone, a call whose
  // person differs from its assistant's, and a reply without its output count.
  await query(
    `insert into ai_usage (id, created_at, user_id, assistant_id, kind, connection_id, model, input, output) values
     ('00000000-0000-4000-8000-000000000101', now() - interval '3 days', null, '00000000-0000-4000-8000-0000000000a1', 'reply', '00000000-0000-4000-8000-0000000000c1', 'gpt-6.3-astra', 1000, 100),
     ('00000000-0000-4000-8000-000000000102', now(), 'mia', null, 'draft', '00000000-0000-4000-8000-0000000000c1', 'gpt-6.3-astra', 500, 50),
     ('00000000-0000-4000-8000-000000000103', now(), 'mia', '00000000-0000-4000-8000-0000000000a1', 'reply', null, 'gpt-6.3-astra', 500, 50),
     ('00000000-0000-4000-8000-000000000104', now(), 'omar', '00000000-0000-4000-8000-0000000000a1', 'reply', '00000000-0000-4000-8000-0000000000c1', 'gpt-6.3-astra', 500, 50),
     ('00000000-0000-4000-8000-000000000105', now(), 'mia', '00000000-0000-4000-8000-0000000000a1', 'reply', '00000000-0000-4000-8000-0000000000c1', 'gpt-6.3-astra', 500, null)`,
  );
  await migrateDb(db.db);
});

afterAll(async () => {
  await db.pool.end();
  await container.stop();
});

const rows = async () =>
  (await query(`select right(id::text, 3) as id, user_id, space_id, input, output, cost from ai_usage order by id`))
    .rows;

describe('usage history', () => {
  it('keeps every earlier call and its counts, and takes the space only from its own assistant', async () => {
    expect(await rows()).toEqual([
      {
        id: '101',
        user_id: 'mia',
        space_id: '00000000-0000-4000-8000-000000000001',
        input: 1000,
        output: 100,
        cost: { provider: 'chatgpt', earlier: true, status: 'pending', usd: null },
      },
      {
        id: '102',
        user_id: 'mia',
        space_id: null,
        input: 500,
        output: 50,
        cost: { provider: 'chatgpt', earlier: true, status: 'pending', usd: null },
      },
      {
        id: '103',
        user_id: 'mia',
        space_id: '00000000-0000-4000-8000-000000000001',
        input: 500,
        output: 50,
        cost: { provider: null, earlier: true, status: 'no-price', usd: null },
      },
      {
        id: '104',
        user_id: 'omar',
        space_id: null,
        input: 500,
        output: 50,
        cost: { provider: 'chatgpt', earlier: true, status: 'pending', usd: null },
      },
      {
        id: '105',
        user_id: 'mia',
        space_id: '00000000-0000-4000-8000-000000000001',
        input: 500,
        output: null,
        cost: { provider: 'chatgpt', earlier: true, status: 'pending', usd: null },
      },
    ]);
  });

  it('prices waiting calls once with the catalog, and never changes a price already set', async () => {
    if (!CATALOG) throw new Error('The catalog was not read.');
    await query(
      `update ai_usage set cost = '{"provider":"chatgpt","earlier":true,"status":"priced","usd":"9.99"}' where id = '00000000-0000-4000-8000-000000000104'`,
    );
    expect(await priceWaitingUsage(db.db, CATALOG)).toBe(3);
    const costs = Object.fromEntries((await rows()).map((row) => [row.id, row.cost]));
    expect(costs).toEqual({
      '101': { provider: 'chatgpt', earlier: true, status: 'priced', usd: '0.012' },
      '102': { provider: 'chatgpt', earlier: true, status: 'priced', usd: '0.006' },
      '103': { provider: null, earlier: true, status: 'no-price', usd: null },
      '104': { provider: 'chatgpt', earlier: true, status: 'priced', usd: '9.99' },
      '105': { provider: 'chatgpt', earlier: true, status: 'missing-counts', usd: null },
    });
    expect(await priceWaitingUsage(db.db, CATALOG)).toBe(0);
  });

  it('keeps the space of a deleted assistant, and the call on the server when the space goes', async () => {
    await query(`delete from assistants where id = '00000000-0000-4000-8000-0000000000a1'`);
    expect((await rows()).find((row) => row.id === '101')?.space_id).toBe('00000000-0000-4000-8000-000000000001');
    await query(`delete from ai_connections`);
    expect((await rows()).find((row) => row.id === '101')?.cost.usd).toBe('0.012');
    await query(`delete from spaces`);
    expect((await rows()).find((row) => row.id === '101')).toMatchObject({ space_id: null, input: 1000 });
  });
});
