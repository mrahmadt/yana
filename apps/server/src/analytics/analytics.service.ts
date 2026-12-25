import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AnalyticsReport } from '@app/cloud-protocol';
import type { AnalyticsView } from '@app/contracts';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { ModelCatalogService } from '../ai/model-catalog';
import type { Config } from '../config';
import type { Db } from '../db';
import { PluginCatalogService } from '../plugins/catalog';
import { ServerSettingsService } from '../settings/server-settings.service';
import { SettingsStore } from '../settings/settings-store';
import { CONFIG, DB } from '../tokens';
import { analyticsReport } from './report';

const HOUR_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * HOUR_MS;

// `sentMonth`: the month of the last report. `refusedMonth`: the month whose report Yana Cloud refused. `next`: when the
// next one is due.
export type StoredAnalytics = { on?: boolean; sentMonth?: string; refusedMonth?: string; next?: string };

const { version: VERSION } = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as {
  version: string;
};
const monthOf = (date: Date) => date.toISOString().slice(0, 7);

// Anonymous analytics, off until the admin turns them on: one report a month to Yana Cloud, with nothing that says
// which server sent it. It is sent at a random time in the first week, so that its time says nothing either.
@Injectable()
export class AnalyticsService implements OnApplicationShutdown {
  private readonly logger = new Logger('Analytics');
  private timer: NodeJS.Timeout | undefined;
  private fetchImpl: typeof fetch = fetch;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(ServerSettingsService) private readonly server: ServerSettingsService,
    @Inject(ModelCatalogService) private readonly models: ModelCatalogService,
    @Inject(PluginCatalogService) private readonly plugins: PluginCatalogService,
  ) {}

  start(): void {
    const tick = () => void this.check().catch((error) => this.logger.warn(String(error)));
    tick();
    this.timer = setInterval(tick, HOUR_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  async view(): Promise<AnalyticsView> {
    const { on = false, sentMonth = null } = await this.stored();
    return { on, sentMonth, report: await this.report() };
  }

  async turn(on: boolean): Promise<void> {
    await this.save({ on });
  }

  // Sends this month's report when it is due. One that fails is tried again an hour later.
  async check(now = new Date()): Promise<void> {
    const { on, sentMonth, refusedMonth, next } = await this.stored();
    const month = monthOf(now);
    if (!on || sentMonth === month || refusedMonth === month) return;
    if (!(await this.setupFinished())) return;
    if (!next || monthOf(new Date(next)) !== month) {
      const monthEnd = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1);
      // Two hours before the end at the latest, for the hourly check to find it.
      const span = Math.max(0, Math.min(WEEK_MS, monthEnd - 2 * HOUR_MS - now.getTime()));
      await this.save({ next: new Date(now.getTime() + Math.random() * span).toISOString() });
      return;
    }
    if (now < new Date(next)) return;
    const response = await this.fetchImpl(new URL('/api/analytics', this.config.YANA_CLOUD_URL), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'Yana' },
      body: JSON.stringify(await this.report()),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    // A report that Yana Cloud refuses is not sent again and again.
    const refused = response.status === 400;
    if (!response.ok && !refused) throw new Error(`Yana Cloud did not take the report: HTTP ${response.status}`);
    if (refused) this.logger.warn('Yana Cloud refused the report of this month.');
    await this.save(refused ? { refusedMonth: month } : { sentMonth: month });
  }

  private async report(): Promise<AnalyticsReport> {
    return analyticsReport({
      db: this.db,
      config: this.config,
      version: VERSION,
      row: await this.settings.get(),
      effort: await this.server.effort(),
      models: this.models.current(),
      plugins: this.plugins,
    });
  }

  private async setupFinished(): Promise<boolean> {
    return Boolean(((await this.settings.get()).setup as { finishedAt?: string }).finishedAt);
  }

  private async stored(): Promise<StoredAnalytics> {
    return ((await this.settings.get()).analytics as StoredAnalytics | null) ?? {};
  }

  // Over what is stored now: the admin may have turned them off while a report was sent.
  private async save(change: StoredAnalytics): Promise<void> {
    await this.settings.update({ analytics: { ...(await this.stored()), ...change } });
  }
}
