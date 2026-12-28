import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SECURITY_NOTICE_PATH, SecurityNoticeFileSchema, SecurityNoticeSchema } from '@app/cloud-protocol';
import {
  type NewVersion,
  type SecurityNoticeView,
  UPDATE_RESULTS,
  type UpdateRun,
  type UpdatesView,
} from '@app/contracts';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { BackupsService } from '../backups/backups.service';
import { type ComputerClient, ComputerServiceError, computerClient } from '../computers/client';
import type { Config } from '../config';
import type { Db } from '../db';
import { user } from '../db/schema';
import { ConflictException, ServiceUnavailableException } from '../errors';
import { PhonesService } from '../phones/phones.service';
import { noteError } from '../quiet-errors';
import { SettingsStore } from '../settings/settings-store';
import { CONFIG, DB } from '../tokens';
import { isNewer, KnownReleaseSchema, newestRelease } from './releases';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const StoredSchema = z.object({
  checkedAt: z.string().nullable().default(null),
  failed: z.boolean().default(false),
  release: KnownReleaseSchema.nullable().default(null),
  remindAt: z.string().nullable().default(null),
  notice: SecurityNoticeSchema.nullable().default(null),
});
type Stored = z.output<typeof StoredSchema>;

const { version: INSTALLED } = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as {
  version: string;
};

// Looks for a new version of Yana at the start and then once a day; after a check that failed, an hour later. Asks Yana
// Cloud every hour for a security notice.
@Injectable()
export class UpdatesService implements OnApplicationShutdown {
  private readonly logger = new Logger('Updates');
  readonly installed: string = INSTALLED;
  private triedAt = 0;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;
  private fetchImpl: typeof fetch = fetch;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(BackupsService) private readonly backups: BackupsService,
    @Inject(PhonesService) private readonly phones: PhonesService,
  ) {}

  async start(): Promise<void> {
    if (this.config.UPDATE_CHECK === 'off') return;
    const tick = async () => {
      await this.readNotice();
      const { checkedAt, release, notice } = await this.stored();
      // The version that a notice is about may be newer than the last daily check.
      const unknown = this.concerns(notice) && (!release || isNewer(notice.fixedIn, release.version));
      if (unknown || !checkedAt || Date.now() - Date.parse(checkedAt) >= DAY_MS) await this.check();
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
    const { checkedAt, failed, remindAt, release } = await this.stored();
    const newer = this.newer({ release });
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
    if (!this.running && Date.now() - this.triedAt < MINUTE_MS) return;
    await this.readNotice();
    await this.check();
  }

  // The security notice for an admin: none once this server has the version that solves the problem, or while the admin
  // asked to be reminded tomorrow.
  async notice(userId: string): Promise<SecurityNoticeView | null> {
    const { notice } = await this.stored();
    if (!this.concerns(notice)) return null;
    const [own] = await this.db.select({ later: user.securityLater }).from(user).where(eq(user.id, userId));
    if (own?.later?.id === notice.id && Date.parse(own.later.until) > Date.now()) return null;
    return { ...notice, installed: this.installed };
  }

  async noticeLater(userId: string, id: string): Promise<void> {
    const until = new Date(Date.now() + DAY_MS).toISOString();
    await this.db.update(user).set({ securityLater: { id, until } }).where(eq(user.id, userId));
  }

  private concerns(notice: Stored['notice']): notice is NonNullable<Stored['notice']> {
    return notice !== null && this.config.UPDATE_CHECK !== 'off' && isNewer(notice.fixedIn, this.installed);
  }

  // When Yana Cloud does not answer, the last notice stays. The request says nothing about this server.
  private async readNotice(): Promise<void> {
    try {
      const response = await this.fetchImpl(new URL(SECURITY_NOTICE_PATH, this.config.YANA_CLOUD_URL), {
        headers: { 'user-agent': 'Yana' },
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new Error(`Yana Cloud answered HTTP ${response.status}`);
      const { notice } = SecurityNoticeFileSchema.parse(await response.json());
      const { notice: before } = await this.stored();
      if (notice?.id === before?.id) return;
      await this.save({ notice });
      if (this.concerns(notice)) await this.phones.tellSecurity(notice.id);
    } catch (error) {
      noteError('updates', error);
    }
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
    return StoredSchema.catch({ checkedAt: null, failed: false, release: null, remindAt: null, notice: null }).parse(
      (await this.settings.get()).updates ?? {},
    );
  }

  private async save(values: Partial<Stored>): Promise<void> {
    await this.settings.update({ updates: { ...(await this.stored()), ...values } });
  }
}
