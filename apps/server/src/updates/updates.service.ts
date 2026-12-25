import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NewVersion, UpdatesView } from '@app/contracts';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { z } from 'zod';
import type { Config } from '../config';
import { SettingsStore } from '../settings/settings-store';
import { CONFIG } from '../tokens';
import { isNewer, KnownReleaseSchema, newestRelease } from './releases';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const StoredSchema = z.object({
  checkedAt: z.string().nullable().default(null),
  failed: z.boolean().default(false),
  release: KnownReleaseSchema.nullable().default(null),
  remindAt: z.string().nullable().default(null),
});
type Stored = z.output<typeof StoredSchema>;

const { version: INSTALLED } = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as {
  version: string;
};

// Looks for a new version of Yana at the start and then once a day; after a check that failed, an hour later.
@Injectable()
export class UpdatesService implements OnApplicationShutdown {
  private readonly logger = new Logger('Updates');
  private readonly installed: string = INSTALLED;
  private triedAt = 0;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;
  private fetchImpl: typeof fetch = fetch;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
  ) {}

  async start(): Promise<void> {
    if (this.config.UPDATE_CHECK === 'off') return;
    const tick = async () => {
      const { checkedAt } = await this.stored();
      if (!checkedAt || Date.now() - Date.parse(checkedAt) >= DAY_MS) await this.check();
    };
    const quietly = () => void tick().catch((error) => this.logger.warn(String(error)));
    quietly();
    this.timer = setInterval(quietly, HOUR_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  async view(): Promise<UpdatesView> {
    const { checkedAt, failed, remindAt, ...stored } = await this.stored();
    return {
      version: this.installed,
      source: this.config.YANA_INSTALL === 'source',
      off: this.config.UPDATE_CHECK === 'off',
      checkedAt,
      failed,
      newer: this.newer(stored),
      remindAt: remindAt && Date.parse(remindAt) > Date.now() ? remindAt : null,
    };
  }

  async attention(): Promise<boolean> {
    const { newer, remindAt } = await this.view();
    return newer !== null && remindAt === null;
  }

  // Check now, at most once a minute.
  async checkNow(): Promise<void> {
    if (this.config.UPDATE_CHECK === 'off') return;
    if (this.running || Date.now() - this.triedAt >= MINUTE_MS) await this.check();
  }

  async remindLater(): Promise<void> {
    await this.save({ remindAt: new Date(Date.now() + 7 * DAY_MS).toISOString() });
  }

  private newer({ release }: Pick<Stored, 'release'>): NewVersion | null {
    if (!release || this.config.UPDATE_CHECK === 'off' || !isNewer(release.version, this.installed)) return null;
    return {
      version: release.version,
      publishedAt: release.publishedAt,
      notes: release.notes,
      computers: this.config.COMPUTERS_SECRET !== '' && isNewer(release.computersSince, this.installed),
      rules: this.config.COMPUTERS_NETWORK === 'restricted' && isNewer(release.rulesSince, this.installed),
    };
  }

  private check(): Promise<void> {
    this.running ??= this.read().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async read(): Promise<void> {
    this.triedAt = Date.now();
    try {
      const release = await newestRelease(this.fetchImpl);
      await this.save({ release, failed: false, checkedAt: new Date().toISOString() });
    } catch (error) {
      // Said once: it may stay so for days.
      if (!(await this.stored()).failed)
        this.logger.warn(
          `Yana could not look for a new version (${error instanceof Error ? error.message : error}). It tries again every hour.`,
        );
      await this.save({ failed: true });
    }
  }

  private async stored(): Promise<Stored> {
    return StoredSchema.catch({ checkedAt: null, failed: false, release: null, remindAt: null }).parse(
      (await this.settings.get()).updates ?? {},
    );
  }

  private async save(values: Partial<Stored>): Promise<void> {
    await this.settings.update({ updates: { ...(await this.stored()), ...values } });
  }
}
