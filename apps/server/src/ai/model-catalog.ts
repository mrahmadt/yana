import { CATALOG_URLS, type CatalogSource, type ModelCatalog, parseModelCatalog } from '@app/ai';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';
import { modelCatalog } from '../db/schema';
import { noteError } from '../quiet-errors';
import { DB } from '../tokens';
import { priceWaitingUsage } from './usage-history';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MAX_BYTES = 30 * 1024 * 1024;

// The model information file of the chosen source (models.dev or LiteLLM), downloaded at first start and then once a
// day, kept in the database and read from memory. When a download fails or gives a file that cannot be read, the last
// copy stays and the next try is an hour later. A saved copy of the other source answers until the new file arrives.
@Injectable()
export class ModelCatalogService implements OnApplicationShutdown {
  private readonly logger = new Logger('ModelCatalog');
  private catalog: ModelCatalog | null = null;
  private source: CatalogSource = 'models.dev';
  private fetchedAt = 0;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;
  private pricing: Promise<void> | null = null;

  constructor(@Inject(DB) private readonly db: Db) {}

  current(): ModelCatalog | null {
    return this.catalog;
  }

  // Loads the saved copy and starts the refresh timer. The first download runs in the background.
  async start(source: CatalogSource, fetchImpl: typeof fetch = fetch): Promise<void> {
    this.source = source;
    const [row] = await this.db.select().from(modelCatalog).where(eq(modelCatalog.id, 1));
    if (row) {
      this.catalog = parseModelCatalog(row.source, row.data);
      // A copy of the other source, or one that cannot be read, is replaced at once.
      if (row.source === source && this.catalog) this.fetchedAt = row.fetchedAt.getTime();
      void this.priceWaiting();
    }
    const tick = () => {
      if (Date.now() - this.fetchedAt >= DAY_MS) void this.refresh(fetchImpl);
    };
    tick();
    this.timer = setInterval(tick, HOUR_MS);
    this.timer.unref();
  }

  refresh(fetchImpl: typeof fetch = fetch): Promise<void> {
    this.running ??= this.download(fetchImpl).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async download(fetchImpl: typeof fetch) {
    try {
      const { source } = this;
      const response = await fetchImpl(CATALOG_URLS[source], { signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      if (text.length > MAX_BYTES) throw new Error('the file is too large');
      const data: unknown = JSON.parse(text);
      const catalog = parseModelCatalog(source, data);
      if (!catalog) throw new Error('the file holds no models of OpenAI, Anthropic or Google');
      const fetchedAt = new Date();
      await this.db
        .insert(modelCatalog)
        .values({ id: 1, source, data, fetchedAt })
        .onConflictDoUpdate({ target: modelCatalog.id, set: { source, data, fetchedAt } });
      this.catalog = catalog;
      this.fetchedAt = fetchedAt.getTime();
      void this.priceWaiting();
    } catch (error) {
      noteError('ai', error);
      this.logger.warn(
        `The model information from ${this.source} could not be updated (${error instanceof Error ? error.message : 'unknown error'}). Yana keeps the last copy and tries again in an hour.`,
      );
    }
  }

  // Calls whose price waited for the catalog, priced in the background with the catalog now in memory.
  priceWaiting(): Promise<void> {
    const catalog = this.catalog;
    if (!catalog) return Promise.resolve();
    this.pricing ??= priceWaitingUsage(this.db, catalog)
      .then(() => undefined)
      .catch((error) =>
        this.logger.warn(
          `Earlier AI use could not be priced (${error instanceof Error ? error.message : 'unknown error'}).`,
        ),
      )
      .finally(() => {
        this.pricing = null;
      });
    return this.pricing;
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }
}
