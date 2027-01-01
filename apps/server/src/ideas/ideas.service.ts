import {
  IDEA_DAYS,
  IDEAS_DEFAULTS,
  IDEAS_MAX,
  type Idea,
  type IdeaSource,
  type IdeasPage,
  type IdeasServerSettings,
  type IdeasSettings,
  type IdeasSettingsView,
  type IdeasState,
  type ModelRef,
} from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, isNotNull, sql } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import type { Db } from '../db';
import { type IdeaSourceRef, ideaRounds, ideas, spaces, user } from '../db/schema';
import { NotFoundException } from '../errors';
import { SettingsStore } from '../settings/settings-store';
import { DB } from '../tokens';

const DAY_MS = 24 * 60 * 60 * 1000;

// The ideas still on a person's page in a space: not ended, not older than two weeks, and their assistant is still there.
const onPage = (userId: string, spaceId: string) =>
  and(
    eq(ideas.userId, userId),
    eq(ideas.spaceId, spaceId),
    inArray(ideas.state, ['new', 'seen']),
    isNotNull(ideas.assistantId),
    gt(ideas.createdAt, new Date(Date.now() - IDEA_DAYS * DAY_MS)),
  );
// The page's order: the newest round first, and each round in its own order.
const ORDER = [desc(ideas.createdAt), asc(ideas.rank), asc(ideas.id)];

// What an idea of each source rests on. Plugins come with their own kind.
const KINDS: Record<IdeaSource, IdeaSourceRef['kind'][]> = {
  chats: ['message'],
  memory: ['memory'],
  openWork: ['openWork'],
  routines: ['routine'],
  files: ['file'],
  aboutYou: ['aboutYou', 'spaceAbout'],
  plugins: [],
};

// The Ideas page of a person in a space, and their settings for it. The rounds that make ideas are apart.
@Injectable()
export class IdeasService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(AiService) private readonly ai: AiService,
  ) {}

  // The admin's setting for the whole server.
  async server(): Promise<IdeasServerSettings> {
    return { off: (await this.settings.get()).ideas?.off === true };
  }

  async saveServer(value: IdeasServerSettings): Promise<void> {
    await this.settings.update({ ideas: value });
  }

  // A person's settings: what they chose, over Yana's own.
  async settingsOf(userId: string): Promise<IdeasSettings> {
    const [row] = await this.db.select({ ideas: user.ideas }).from(user).where(eq(user.id, userId));
    return { ...IDEAS_DEFAULTS, ...row?.ideas };
  }

  async view(userId: string): Promise<IdeasSettingsView> {
    const [own, server] = await Promise.all([this.settingsOf(userId), this.server()]);
    return { ...own, allowed: !server.off };
  }

  async save(userId: string, value: IdeasSettings): Promise<void> {
    const before = await this.settingsOf(userId);
    // A model that is chosen now must be offered, with its effort, as for a routine. One that was chosen before and is
    // gone since may stay, so that the person can still change the rest, or turn ideas off.
    const same =
      value.model?.connectionId === before.model?.connectionId &&
      value.model?.model === before.model?.model &&
      (value.model?.effort ?? null) === (before.model?.effort ?? null);
    if (value.model && !same) await this.ai.requireModel(value.model, 'models');
    const own: IdeasSettings = {
      every: value.every,
      sourcesOff: [...new Set(value.sourcesOff)],
      pluginsOff: [...new Set(value.pluginsOff)],
      model: value.model,
    };
    // The ideas that rest on a source that is turned off now leave every page of the person, for good.
    const kinds = own.sourcesOff
      .filter((source) => !before.sourcesOff.includes(source))
      .flatMap((source) => KINDS[source]);
    await this.db.transaction(async (tx) => {
      await tx.update(user).set({ ideas: own }).where(eq(user.id, userId));
      if (!kinds.length) return;
      await tx
        .update(ideas)
        .set({ state: 'gone', endedAt: new Date() })
        .where(
          and(
            eq(ideas.userId, userId),
            inArray(ideas.state, ['new', 'seen']),
            sql`exists (select 1 from jsonb_array_elements(${ideas.sources}) as source where source->>'kind' in ${kinds})`,
          ),
        );
    });
  }

  // The model that makes a person's ideas: their own choice, else the server's assistant model. Null: it is not offered
  // now. A choice that is gone never gives way to another model, which could be another provider's.
  async model(own: IdeasSettings): Promise<ModelRef | null> {
    const { assistantModel } = (await this.settings.get()).aiDefaults as { assistantModel?: ModelRef };
    const ref = own.model ?? assistantModel;
    return ref && (await this.ai.offersModel(ref)) ? ref : null;
  }

  // Whether ideas are made for the person in the space, and why not.
  async state(userId: string, spaceId: string): Promise<IdeasState> {
    if ((await this.server()).off) return 'notAllowed';
    const own = await this.settingsOf(userId);
    if (own.every === 'off') return 'off';
    if (!(await this.model(own))) return own.model ? 'modelGone' : 'noAi';
    const [round] = await this.db
      .select({ outcome: ideaRounds.outcome })
      .from(ideaRounds)
      .where(and(eq(ideaRounds.userId, userId), eq(ideaRounds.spaceId, spaceId)));
    return round?.outcome === 'failed' ? 'failed' : 'ready';
  }

  private async mine(userId: string, spaceId: string): Promise<void> {
    const [space] = await this.db
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(eq(spaces.id, spaceId), eq(spaces.userId, userId)));
    if (!space) throw new NotFoundException('spaces.gone');
  }

  // The page: the ideas of the person in the space, the newest round first and each round in its own order. None while
  // ideas are off.
  async page(userId: string, spaceId: string): Promise<IdeasPage> {
    await this.mine(userId, spaceId);
    const state = await this.state(userId, spaceId);
    if (state === 'off' || state === 'notAllowed') return { state, ideas: [] };
    const rows = await this.db
      .select()
      .from(ideas)
      .where(onPage(userId, spaceId))
      .orderBy(...ORDER)
      .limit(IDEAS_MAX);
    return {
      state,
      ideas: rows.map(
        (row): Idea => ({
          id: row.id,
          assistantId: row.assistantId ?? '',
          picture: row.picture,
          title: row.title,
          text: row.text,
          linked: row.linked ?? null,
          action: row.action,
          message: row.message,
          fresh: row.state === 'new',
          createdAt: row.createdAt.toISOString(),
        }),
      ),
    };
  }

  // How many ideas of the page the person has not seen yet: the number on the side menu.
  async fresh(userId: string, spaceId: string): Promise<number> {
    await this.mine(userId, spaceId);
    if ((await this.server()).off || (await this.settingsOf(userId)).every === 'off') return 0;
    const rows = await this.db
      .select({ state: ideas.state })
      .from(ideas)
      .where(onPage(userId, spaceId))
      .orderBy(...ORDER)
      .limit(IDEAS_MAX);
    return rows.filter((row) => row.state === 'new').length;
  }

  // The person opened the page and saw these ideas. Opening it counts without any idea too: the next round waits for it.
  async seen(userId: string, spaceId: string, ids: string[]): Promise<void> {
    await this.mine(userId, spaceId);
    const now = new Date();
    await this.db.transaction(async (tx) => {
      if (ids.length)
        await tx
          .update(ideas)
          .set({ state: 'seen', seenAt: now })
          .where(and(onPage(userId, spaceId), eq(ideas.state, 'new'), inArray(ideas.id, ids)));
      await tx
        .insert(ideaRounds)
        .values({ userId, spaceId, openedAt: now })
        .onConflictDoUpdate({ target: [ideaRounds.userId, ideaRounds.spaceId], set: { openedAt: now } });
    });
  }

  // Not for me: the idea leaves the page and is kept, so that it does not come back.
  async refuse(userId: string, spaceId: string, id: string): Promise<void> {
    await this.mine(userId, spaceId);
    const [row] = await this.db
      .update(ideas)
      .set({ state: 'refused', endedAt: new Date() })
      .where(and(onPage(userId, spaceId), eq(ideas.id, id)))
      .returning({ id: ideas.id });
    if (!row) throw new NotFoundException('ideas.gone');
  }
}
