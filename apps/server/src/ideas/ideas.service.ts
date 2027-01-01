import {
  IDEA_DAYS,
  IDEAS_DEFAULTS,
  IDEAS_MAX,
  type Idea,
  type IdeaSource,
  type IdeasPage,
  type IdeasRound,
  type IdeasServerSettings,
  type IdeasSettings,
  type IdeasSettingsView,
  type IdeasState,
  type ModelRef,
} from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import type { Db } from '../db';
import { assistantPlugins, assistants, ideaRounds, ideas, plugins, spaces } from '../db/schema';
import { NotFoundException } from '../errors';
import { ServerSettingsService } from '../settings/server-settings.service';
import { SettingsStore } from '../settings/settings-store';
import { DB } from '../tokens';
import { IdeaSources, KINDS } from './sources';

const DAY_MS = 24 * 60 * 60 * 1000;
// A round that was started longer ago than this and has no outcome is not being made any more.
export const RUNNING_MS = 12 * 60_000;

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

// The Ideas page of a person in a space, and the settings of that space for it. The rounds that make ideas are apart.
@Injectable()
export class IdeasService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(IdeaSources) private readonly sources: IdeaSources,
    @Inject(ServerSettingsService) private readonly serverSettings: ServerSettingsService,
  ) {}

  // The admin's setting for the whole server.
  async server(): Promise<IdeasServerSettings> {
    return { off: (await this.settings.get()).ideas?.off === true };
  }

  async saveServer(value: IdeasServerSettings): Promise<void> {
    await this.settings.update({ ideas: value });
  }

  // The settings of a space: what its person chose, over Yana's own.
  async settingsOf(spaceId: string): Promise<IdeasSettings> {
    const [row] = await this.db.select({ ideas: spaces.ideas }).from(spaces).where(eq(spaces.id, spaceId));
    return { ...IDEAS_DEFAULTS, ...row?.ideas };
  }

  // How the last round of the space ended, and whether one is being made now.
  async round(userId: string, spaceId: string): Promise<IdeasRound & { noTools: boolean }> {
    const [row] = await this.db
      .select({ ranAt: ideaRounds.ranAt, outcome: ideaRounds.outcome, noTools: ideaRounds.noTools })
      .from(ideaRounds)
      .where(and(eq(ideaRounds.userId, userId), eq(ideaRounds.spaceId, spaceId)));
    const running = Boolean(row?.ranAt && !row.outcome && Date.now() - row.ranAt.getTime() < RUNNING_MS);
    return {
      running,
      since: running ? (row?.ranAt?.toISOString() ?? null) : null,
      at: row?.ranAt && row.outcome ? row.ranAt.toISOString() : null,
      outcome: row?.outcome === 'failedAgain' ? 'failed' : (row?.outcome ?? null),
      noTools: row?.noTools ?? false,
    };
  }

  async view(userId: string, spaceId: string): Promise<IdeasSettingsView> {
    await this.mine(userId, spaceId);
    const [own, server, team, search, { noTools, ...round }] = await Promise.all([
      this.settingsOf(spaceId),
      this.server(),
      this.db
        .select({ id: assistants.id, name: assistants.name })
        .from(assistants)
        .where(and(eq(assistants.spaceId, spaceId), eq(assistants.userId, userId)))
        .orderBy(asc(assistants.createdAt), asc(assistants.id)),
      this.serverSettings.searchSettings(),
      this.round(userId, spaceId),
    ]);
    const used = team.length
      ? await this.db
          .selectDistinct({ id: plugins.id, name: plugins.name })
          .from(assistantPlugins)
          .innerJoin(plugins, eq(plugins.id, assistantPlugins.pluginId))
          .where(
            inArray(
              assistantPlugins.assistantId,
              team.map((assistant) => assistant.id),
            ),
          )
          .orderBy(asc(plugins.name), asc(plugins.id))
      : [];
    return {
      ...own,
      allowed: !server.off,
      plugins: used,
      assistants: team,
      webSearch: search !== null,
      noTools,
      round,
    };
  }

  async save(userId: string, spaceId: string, value: IdeasSettings): Promise<void> {
    await this.mine(userId, spaceId);
    const before = await this.settingsOf(spaceId);
    // A model that is chosen now must be offered, with its effort, as for a routine. One that was chosen before and is
    // gone since may stay, so that the person can still change the rest, or turn ideas off.
    const same =
      value.model?.connectionId === before.model?.connectionId &&
      value.model?.model === before.model?.model &&
      (value.model?.effort ?? null) === (before.model?.effort ?? null);
    if (value.model && !same) await this.ai.requireModel(value.model, 'models');
    const own: IdeasSettings = {
      every: value.every,
      model: value.model,
      readingCalls: value.readingCalls,
      range: value.range,
      sourcesOff: [...new Set(value.sourcesOff)],
      pluginsOff: [...new Set(value.pluginsOff)],
      assistantsOff: [...new Set(value.assistantsOff)],
    };
    // The ideas that rest on what is turned off now (a source, a plugin, something of an assistant that is left out) or
    // that are for such an assistant leave the page of the space, for good.
    const added = (now: string[], was: string[]) => now.filter((each) => !was.includes(each));
    const kinds = added(own.sourcesOff, before.sourcesOff).flatMap((source) => KINDS[source as IdeaSource]);
    const left = added(own.pluginsOff, before.pluginsOff);
    const out = added(own.assistantsOff, before.assistantsOff);
    const rests = (on: ReturnType<typeof sql>) =>
      sql`exists (select 1 from jsonb_array_elements(${ideas.sources}) as source where ${on})`;
    const theirs = await this.sources.restingOn(userId, spaceId, out);
    const gone = [
      ...(kinds.length ? [rests(sql`source->>'kind' in ${kinds}`)] : []),
      ...(left.length ? [rests(sql`source->>'kind' = 'plugin' and source->>'id' in ${left}`)] : []),
      ...(out.length ? [inArray(ideas.assistantId, out)] : []),
      ...(theirs.length ? [inArray(ideas.id, theirs)] : []),
    ];
    await this.db.transaction(async (tx) => {
      await tx.update(spaces).set({ ideas: own }).where(eq(spaces.id, spaceId));
      // What the last round said of its model is not said of another one.
      if (!same) await tx.update(ideaRounds).set({ noTools: false }).where(eq(ideaRounds.spaceId, spaceId));
      if (!gone.length) return;
      await tx
        .update(ideas)
        .set({ state: 'gone', endedAt: new Date() })
        .where(
          and(eq(ideas.userId, userId), eq(ideas.spaceId, spaceId), inArray(ideas.state, ['new', 'seen']), or(...gone)),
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
    const own = await this.settingsOf(spaceId);
    if (own.every === 'off') return 'off';
    if (!(await this.model(own))) return own.model ? 'modelGone' : 'noAi';
    const [round] = await this.db
      .select({ outcome: ideaRounds.outcome })
      .from(ideaRounds)
      .where(and(eq(ideaRounds.userId, userId), eq(ideaRounds.spaceId, spaceId)));
    return round?.outcome === 'failed' || round?.outcome === 'failedAgain' ? 'failed' : 'ready';
  }

  // The space is the person's own, or it is not there for them.
  async mine(userId: string, spaceId: string): Promise<void> {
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
    // An idea leaves with what it rests on.
    await this.sources.sweep(userId, spaceId);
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

  // The ideas of the page that the person has not seen yet: the number on the side menu, and a phone's notification.
  async fresh(userId: string, spaceId: string): Promise<{ title: string }[]> {
    await this.mine(userId, spaceId);
    if ((await this.server()).off || (await this.settingsOf(spaceId)).every === 'off') return [];
    await this.sources.sweep(userId, spaceId);
    const rows = await this.db
      .select({ state: ideas.state, title: ideas.title })
      .from(ideas)
      .where(onPage(userId, spaceId))
      .orderBy(...ORDER)
      .limit(IDEAS_MAX);
    return rows.filter((row) => row.state === 'new');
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
