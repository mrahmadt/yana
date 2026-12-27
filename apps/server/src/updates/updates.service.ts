import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type NewVersion, UPDATE_RESULTS, type UpdateRun, type UpdatesView } from '@app/contracts';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { z } from 'zod';
import { BackupsService } from '../backups/backups.service';
import { type ComputerClient, ComputerServiceError, computerClient } from '../computers/client';
import type { Config } from '../config';
import { ConflictException, ServiceUnavailableException } from '../errors';
import { noteError } from '../quiet-errors';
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
  readonly installed: string = INSTALLED;
  private triedAt = 0;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;
  private fetchImpl: typeof fetch = fetch;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(BackupsService) private readonly backups: BackupsService,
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
    const newer = this.newer(stored);
    const run = await this.run();
    return {
      version: this.installed,
      install:
        this.config.YANA_INSTALL === 'source'
          ? 'source'
          : newer?.rules
            ? 'rules'
            : run?.state === 'unknown' || !this.client()
              ? 'computers'
              : 'button',
      off: this.config.UPDATE_CHECK === 'off',
      checkedAt,
      failed,
      newer,
      remindAt: remindAt && Date.parse(remindAt) > Date.now() ? remindAt : null,
      run,
    };
  }

  async attention(): Promise<boolean> {
    return (await this.ready()) !== null;
  }

  // The new version that admins are told about: none while they asked to be reminded later.
  async ready(): Promise<{ version: string; installed: string } | null> {
    const { remindAt, ...stored } = await this.stored();
    const newer = this.newer(stored);
    if (!newer || (remindAt && Date.parse(remindAt) > Date.now())) return null;
    return { version: newer.version, installed: this.installed };
  }

  // For the About page. The published date is known only while the installed version is the newest release.
  async about(): Promise<{ version: string; publishedAt: string | null; newer: string | null; upToDate: boolean }> {
    const { checkedAt, failed, ...stored } = await this.stored();
    const newer = this.newer(stored)?.version ?? null;
    return {
      version: this.installed,
      publishedAt: stored.release?.version === this.installed ? stored.release.publishedAt : null,
      newer,
      upToDate: this.config.UPDATE_CHECK !== 'off' && !newer && !failed && checkedAt !== null,
    };
  }

  // Installs the new version that the page showed. The computer service starts its updater, which stops this server.
  async install(version: string): Promise<void> {
    const { newer, install, run } = await this.view();
    if (newer?.version !== version) throw new ConflictException('updates.changed');
    const client = this.client();
    if (install !== 'button' || !client) throw new ConflictException('updates.command');
    if (run?.state === 'running') throw new ConflictException('updates.runs');
    if (this.backups.isBusy()) throw new ConflictException('updates.backup');
    await this.asked(client.startUpdate(version));
  }

  // Closes the message about the last update.
  async closeRun(): Promise<void> {
    const client = this.client();
    if (client) await this.asked(client.closeUpdate());
  }

  private async asked(answer: Promise<unknown>): Promise<void> {
    try {
      await answer;
    } catch (error) {
      if (error instanceof ComputerServiceError && error.code === 'busy')
        throw new ConflictException('updates.unfinished');
      noteError('updates', error);
      this.logger.warn(`The computer service did not do it: ${error instanceof Error ? error.message : error}`);
      throw new ServiceUnavailableException('updates.noAnswer');
    }
  }

  private client(): ComputerClient | null {
    const { COMPUTERS_URL, COMPUTERS_SECRET } = this.config;
    return COMPUTERS_SECRET ? computerClient(COMPUTERS_URL, COMPUTERS_SECRET) : null;
  }

  private async run(): Promise<UpdateRun | null> {
    const client = this.config.YANA_INSTALL === 'source' ? null : this.client();
    if (!client) return null;
    const update = await client.update().catch(() => undefined);
    if (update === undefined) return { state: 'unknown' };
    if (!update) return null;
    const { version, running } = update;
    if (running) return { state: 'running', version };
    const result = UPDATE_RESULTS.find((each) => each === update.result);
    return result ? { state: 'ended', version, result } : { state: 'stopped', version };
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
      noteError('updates', error);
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
