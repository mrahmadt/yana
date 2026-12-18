import { CATALOG_URLS, type CatalogSource } from '@app/ai';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ModelCatalogService } from '../src/ai/model-catalog';
import { createDb, migrateDb } from '../src/db';
import { modelCatalog } from '../src/db/schema';

// Files as each source gives them, trimmed to a model of each main provider with its window and effort levels.
const MODELS_DEV_ROW = {
  type: 'chat',
  limit: { context: 1000000, output: 128000 },
  capabilities: { reasoning: { supported: true, effort: ['low', 'high'] } },
};
const litellmRow = (provider: string) => ({
  litellm_provider: provider,
  mode: 'chat',
  max_input_tokens: 1000000,
  supports_reasoning: true,
  supports_high_reasoning_effort: true,
});
const FILES: Record<CatalogSource, unknown> = {
  'models.dev': {
    openai: { models: { 'gpt-6.3-astra': MODELS_DEV_ROW } },
    anthropic: { models: { 'claude-opus-5-5': MODELS_DEV_ROW } },
    google: { models: { 'gemini-4-neon': MODELS_DEV_ROW } },
  },
  litellm: {
    'gpt-5.4-nano': litellmRow('openai'),
    'claude-haiku-5-5': litellmRow('anthropic'),
    'gemini/gemini-3-flash-preview': litellmRow('gemini'),
  },
};
// An OpenAI model that only the file of each source has.
const ONLY_IN: Record<CatalogSource, string> = { 'models.dev': 'gpt-6.3-astra', litellm: 'gpt-5.4-nano' };
const OTHER: Record<CatalogSource, CatalogSource> = { 'models.dev': 'litellm', litellm: 'models.dev' };
const HOUR_MS = 60 * 60 * 1000;

let container: StartedPostgreSqlContainer;
let db: ReturnType<typeof createDb>;
let service: ModelCatalogService;

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:0.8.7-pg18-trixie').start();
  db = createDb(container.getConnectionUri());
  await migrateDb(db.db);
});

afterAll(async () => {
  await db.pool.end();
  await container.stop();
});

beforeEach(async () => {
  await db.db.delete(modelCatalog);
  service = new ModelCatalogService(db.db);
});

afterEach(() => service.onApplicationShutdown());

// A fetch that answers each source's address with that source's file, and keeps the addresses it was asked for.
function fakeFetch(respond?: () => Response) {
  const urls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    if (respond) return respond();
    return Response.json(url === CATALOG_URLS.litellm ? FILES.litellm : FILES['models.dev']);
  }) as typeof fetch;
  return { fetchImpl, urls };
}

async function save(source: CatalogSource, ageMs: number, data = FILES[source]) {
  await db.db.insert(modelCatalog).values({ id: 1, source, data, fetchedAt: new Date(Date.now() - ageMs) });
}

async function saved() {
  const [row] = await db.db.select().from(modelCatalog);
  return row;
}

const knows = (source: CatalogSource) => service.current()?.lookup('openai', ONLY_IN[source]) !== undefined;

describe('ModelCatalogService', () => {
  it.each(['models.dev', 'litellm'] as const)('downloads the %s file on a first start', async (source) => {
    const { fetchImpl, urls } = fakeFetch();
    await service.start(source, fetchImpl);
    // Waits for the download that the start began.
    await service.refresh(fetchImpl);
    expect(urls).toEqual([CATALOG_URLS[source]]);
    expect(await saved()).toMatchObject({ source, data: FILES[source] });
    expect(knows(source)).toBe(true);
  });

  it.each(['models.dev', 'litellm'] as const)(
    'answers from a saved copy of the other source until the %s file arrives',
    async (source) => {
      await save(OTHER[source], HOUR_MS);
      const { fetchImpl, urls } = fakeFetch();
      await service.start(source, fetchImpl);
      expect(knows(OTHER[source])).toBe(true);
      await service.refresh(fetchImpl);
      expect(urls).toEqual([CATALOG_URLS[source]]);
      expect((await saved())?.source).toBe(source);
      expect(knows(source)).toBe(true);
      expect(knows(OTHER[source])).toBe(false);
    },
  );

  it('replaces at once a saved copy that cannot be read', async () => {
    await save('models.dev', HOUR_MS, { openai: {} });
    const { fetchImpl, urls } = fakeFetch();
    await service.start('models.dev', fetchImpl);
    await service.refresh(fetchImpl);
    expect(urls).toEqual([CATALOG_URLS['models.dev']]);
    expect(await saved()).toMatchObject({ source: 'models.dev', data: FILES['models.dev'] });
    expect(knows('models.dev')).toBe(true);
  });

  it('prices the calls that waited for it once a catalog is read', async () => {
    await db.db.execute(
      sql`insert into ai_usage (kind, model, input, output, cost) values ('reply', 'gpt-6.3-astra', 10, 1, '{"provider":"openai","earlier":true,"status":"pending","usd":null}')`,
    );
    await save('models.dev', HOUR_MS);
    await service.start('models.dev', fakeFetch().fetchImpl);
    await service.priceWaiting();
    const { rows } = await db.pool.query(`select cost->>'status' as status from ai_usage`);
    // The trimmed file has no prices: the call is settled as unpriced, not left waiting.
    expect(rows).toEqual([{ status: 'no-price' }]);
    await db.pool.query('delete from ai_usage');
  });

  it('does not download again a copy of the same source saved within the day', async () => {
    await save('models.dev', HOUR_MS);
    const { fetchImpl, urls } = fakeFetch();
    await service.start('models.dev', fetchImpl);
    expect(urls).toEqual([]);
    expect(knows('models.dev')).toBe(true);
  });

  it.each([
    ['a refused download', () => new Response('busy', { status: 503 })],
    ['a file without the main providers', () => Response.json({ openai: { models: { 'gpt-6.3-astra': {} } } })],
    ["the other source's file", () => Response.json(FILES.litellm)],
  ])('keeps the saved copy after %s', async (_, respond) => {
    await save('models.dev', 25 * HOUR_MS);
    const { fetchImpl, urls } = fakeFetch(respond);
    await service.start('models.dev', fetchImpl);
    await service.refresh(fetchImpl);
    expect(urls).toHaveLength(1);
    expect(await saved()).toMatchObject({ source: 'models.dev', data: FILES['models.dev'] });
    expect(knows('models.dev')).toBe(true);
  });
});
