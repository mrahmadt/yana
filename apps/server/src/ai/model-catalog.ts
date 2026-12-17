import { CATALOG_URLS, type ModelCatalog, parseModelCatalog } from '@app/ai';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';
import { modelCatalog } from '../db/schema';
import { DB } from '../tokens';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MAX_BYTES = 30 * 1024 * 1024;

// LiteLLM's model file, downloaded at first start and then once a day, kept in the database and read from memory. When a
// download fails, the last copy stays and the next try is an hour later.
@Injectable()
export class ModelCatalogService implements OnApplicationShutdown {
  private readonly logger = new Logger('ModelCatalog');
  private catalog: ModelCatalog | null = null;
  private fetchedAt = 0;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;

  constructor(@Inject(DB) private readonly db: Db) {}

  current(): ModelCatalog | null {
    return this.catalog;
  }

  // Loads the saved copy and starts the refresh timer. The first download runs in the background.
  async start(fetchImpl: typeof fetch = fetch): Promise<void> {
    const [row] = await this.db.select().from(modelCatalog).where(eq(modelCatalog.id, 1));
    if (row) {
      this.catalog = parseModelCatalog('litellm', row.data);
      this.fetchedAt = row.fetchedAt.getTime();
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
      const response = await fetchImpl(CATALOG_URLS.litellm, { signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      if (text.length > MAX_BYTES) throw new Error('the file is too large');
      const data: unknown = JSON.parse(text);
      const catalog = parseModelCatalog('litellm', data);
      if (!catalog) throw new Error('the file holds no models of OpenAI, Anthropic or Google');
      const fetchedAt = new Date();
      await this.db
        .insert(modelCatalog)
        .values({ id: 1, data, fetchedAt })
        .onConflictDoUpdate({ target: modelCatalog.id, set: { data, fetchedAt } });
      this.catalog = catalog;
      this.fetchedAt = fetchedAt.getTime();
    } catch (error) {
      this.logger.warn(
        `The model information could not be downloaded (${error instanceof Error ? error.message : 'unknown error'}). Yana tries again in an hour.`,
      );
    }
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }
}
