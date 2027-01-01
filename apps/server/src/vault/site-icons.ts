import { addressProblem, type SiteIconSettings, SiteIconSettingsSchema } from '@app/contracts';
import { readBytes } from '@app/search';
import { Body, Controller, Get, HttpCode, Inject, Injectable, Logger, Put, UseGuards } from '@nestjs/common';
import { eq, inArray, isNull } from 'drizzle-orm';
import type { Db } from '../db';
import { siteIcons } from '../db/schema';
import { AdminGuard } from '../guards';
import { parseBody } from '../http';
import { noteError } from '../quiet-errors';
import { SettingsStore } from '../settings/settings-store';
import { DB } from '../tokens';
import { findIcon } from './site-icon';

const DAY_MS = 24 * 60 * 60 * 1000;
// How long an icon is kept before Yana looks again, and how long a website without one is left alone.
const FOUND_MS = 30 * DAY_MS;
const MISSED_MS = DAY_MS;
const READ_MS = 4000;
const AT_ONCE = 8;

type Item = { id: string; kind: string; address: string | null };

// The website whose icon an item shows: a login's or an API key's on the internet, never a device at home.
function hostOf(item: Item): string | null {
  if ((item.kind !== 'login' && item.kind !== 'apiKey') || !item.address) return null;
  return addressProblem(item.address, true) ? null : new URL(item.address).hostname;
}

// The icons of the websites in the vaults, each looked for once for the whole server and kept in the database.
@Injectable()
export class SiteIcons {
  // For tests: how an icon is found.
  find = (host: string, outside: boolean) => findIcon(host, (url) => readBytes(url, { timeoutMs: READ_MS }), outside);
  // The hosts being looked for, or waiting for their turn.
  private readonly looking = new Set<string>();
  private readonly waiting: string[] = [];
  private running = 0;
  private readonly logger = new Logger(SiteIcons.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
  ) {}

  // The icons that are there, by item, each as a mark that changes with it. It starts to look for the others, and again
  // for the old ones; `finding`: some were never looked for before, so the list is worth reading again soon.
  async known(items: Item[]): Promise<{ icons: Map<string, string>; finding: boolean }> {
    const icons = new Map<string, string>();
    const hosts = new Map(items.flatMap((item) => [[item.id, hostOf(item)] as const]));
    const wanted = [...new Set([...hosts.values()].filter((host) => host !== null))];
    if (!wanted.length) return { icons, finding: false };
    const rows = await this.db
      .select({ host: siteIcons.host, checkedAt: siteIcons.checkedAt, missing: isNull(siteIcons.png) })
      .from(siteIcons)
      .where(inArray(siteIcons.host, wanted));
    const saved = new Map(rows.map((row) => [row.host, row]));
    for (const [id, host] of hosts) {
      const row = host && saved.get(host);
      if (row && !row.missing) icons.set(id, row.checkedAt.getTime().toString(36));
    }
    for (const host of wanted) {
      const row = saved.get(host);
      if (!row || Date.now() - row.checkedAt.getTime() > (row.missing ? MISSED_MS : FOUND_MS)) this.look(host);
    }
    return { icons, finding: wanted.some((host) => !saved.has(host)) };
  }

  async png(item: Item): Promise<Buffer | null> {
    const host = hostOf(item);
    if (!host) return null;
    const [row] = await this.db.select({ png: siteIcons.png }).from(siteIcons).where(eq(siteIcons.host, host));
    return row?.png ?? null;
  }

  async view(): Promise<SiteIconSettings> {
    return { outside: (await this.settings.get()).siteIconsOutside };
  }

  // Turned on, the websites without an icon are looked for again.
  async save({ outside }: SiteIconSettings): Promise<void> {
    await this.settings.update({ siteIconsOutside: outside });
    if (outside) await this.db.delete(siteIcons).where(isNull(siteIcons.png));
  }

  private look(host: string) {
    if (this.looking.has(host)) return;
    this.looking.add(host);
    this.waiting.push(host);
    if (this.running < AT_ONCE) void this.work();
  }

  private async work() {
    this.running += 1;
    for (let host = this.waiting.shift(); host; host = this.waiting.shift()) {
      try {
        const png = await this.find(host, (await this.view()).outside);
        const checkedAt = new Date();
        // An icon that is not found again stays.
        await this.db
          .insert(siteIcons)
          .values({ host, png, checkedAt })
          .onConflictDoUpdate({ target: siteIcons.host, set: { checkedAt, ...(png && { png }) } });
      } catch (error) {
        this.logger.warn(`A website icon could not be saved: ${noteError('requests', error)}`);
      } finally {
        this.looking.delete(host);
      }
    }
    this.running -= 1;
  }
}

// The admin's setting: whether Google's icon service is asked for an icon that a website does not give itself.
@Controller('api/settings/site-icons')
@UseGuards(AdminGuard)
export class SiteIconsController {
  constructor(@Inject(SiteIcons) private readonly icons: SiteIcons) {}

  @Get()
  view(): Promise<SiteIconSettings> {
    return this.icons.view();
  }

  @Put()
  @HttpCode(204)
  async save(@Body() body: unknown): Promise<void> {
    await this.icons.save(parseBody(SiteIconSettingsSchema, body));
  }
}
