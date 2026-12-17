import { CATALOG_URLS, type CatalogSource } from '@app/ai';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ModelCatalogService } from '../src/ai/model-catalog';
import { createDb, migrateDb } from '../src/db';
import { modelCatalog } from '../src/db/schema';

// Files as each source gives them, trimmed to a model of each main provider.
const FILES: Record<CatalogSource, unknown> = {
  'models.dev': {
    openai: {
      models: {
        'gpt-6.3-astra': { type: 'chat', capabilities: { reasoning: { supported: true, effort: ['low', 'high'] } } },
      },
    },
    anthropic: { models: { 'claude-opus-5-5': { type: 'chat' } } },
    google: { models: { 'gemini-4-neon': { type: 'chat' } } },
  },
  litellm: {
    'gpt-5.4-nano': { litellm_provider: 'openai', mode: 'chat' },
    'claude-haiku-5-5': { litellm_provider: 'anthropic', mode: 'chat' },
    'gemini/gemini-3-flash-preview': { litellm_provider: 'gemini', mode: 'chat' },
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

async function save(source: CatalogSource, ageMs: number) {
  await db.db
    .insert(modelCatalog)
    .values({ id: 1, source, data: FILES[source], fetchedAt: new Date(Date.now() - ageMs) });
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
