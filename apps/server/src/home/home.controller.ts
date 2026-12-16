import { defaultKite, type Home } from '@app/contracts';
import { Controller, Get, Inject, Req, UseGuards } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';
import { assistants, spaces } from '../db/schema';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { SettingsStore } from '../settings/settings-store';
import { DB } from '../tokens';

@Controller('api/home')
export class HomeController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
  ) {}

  @Get()
  @UseGuards(SignedInGuard)
  async home(@Req() request: AuthedRequest): Promise<Home> {
    const user = request.user;
    if (!user) throw new Error('No user');
    const rows = await this.db
      .select({
        id: spaces.id,
        name: spaces.name,
        assistantId: assistants.id,
        assistantName: assistants.name,
        personality: assistants.personality,
        kite: assistants.kite,
      })
      .from(spaces)
      .leftJoin(assistants, eq(assistants.id, spaces.mainAssistantId))
      .where(eq(spaces.userId, user.id))
      .orderBy(spaces.createdAt);
    return {
      serverName: (await this.settings.get()).name,
      user: { name: user.name, email: user.email, role: user.role },
      spaces: rows.map((row) => ({
        id: row.id,
        name: row.name,
        mainAssistant: row.assistantId
          ? {
              id: row.assistantId,
              name: row.assistantName ?? '',
              personality: row.personality,
              kite: row.kite ?? defaultKite(row.assistantId),
            }
          : null,
      })),
    };
  }
}
