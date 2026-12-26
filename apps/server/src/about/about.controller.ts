import type { AboutView, DebugReport } from '@app/contracts';
import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import { asc } from 'drizzle-orm';
import type { Config } from '../config';
import type { Db } from '../db';
import { user } from '../db/schema';
import { AdminGuard } from '../guards';
import { SettingsStore } from '../settings/settings-store';
import { CONFIG, DB } from '../tokens';
import { UpdatesService } from '../updates/updates.service';
import { DebugReportService } from './debug-report';
import { databaseVersion, system } from './machine';

@Controller('api/settings/about')
@UseGuards(AdminGuard)
export class AboutController {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(UpdatesService) private readonly updates: UpdatesService,
    @Inject(DebugReportService) private readonly debug: DebugReportService,
  ) {}

  @Get()
  async about(): Promise<AboutView> {
    const [{ name }, version, database, [first]] = await Promise.all([
      this.settings.get(),
      this.updates.about(),
      databaseVersion(this.db),
      this.db.select({ at: user.createdAt }).from(user).orderBy(asc(user.createdAt)).limit(1),
    ]);
    return {
      name,
      address: this.config.PUBLIC_URL,
      ...version,
      installedAt: first?.at.toISOString() ?? null,
      system: system(),
      database,
    };
  }

  @Get('report')
  report(): Promise<DebugReport> {
    return this.debug.report();
  }
}
