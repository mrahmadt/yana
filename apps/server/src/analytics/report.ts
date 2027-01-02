import { statfs } from 'node:fs/promises';
import { availableParallelism, totalmem } from 'node:os';
import { type ModelCatalog, PROVIDERS } from '@app/ai';
import type { AnalyticsReport } from '@app/cloud-protocol';
import {
  type AiDefaults,
  type EffortSettings,
  IDEAS_DEFAULTS,
  type MemorySettings,
  type ModelRef,
} from '@app/contracts';
import { SEARCH_ENGINES } from '@app/search';
import { and, count, countDistinct, eq, gte, isNotNull, sql } from 'drizzle-orm';
import type { Config } from '../config';
import type { Db } from '../db';
import {
  aiConnections,
  aiUsage,
  assistants,
  groups,
  ideas,
  phones,
  pluginServers,
  plugins,
  routines,
  spaces,
  user,
} from '../db/schema';
import type { PluginCatalogService } from '../plugins/catalog';
import type { SettingsRow } from '../settings/settings-store';

const GB = 1024 ** 3;
const PEOPLE_DAYS = 30;

const COUNTS = [0, 1, 5, 10, 25, 50, 100];
const CPUS = [2, 4, 8, 16, 32];
const MEMORY = [4, 8, 16, 32, 64, 128];
const DISK = [10, 50, 100, 500, 1000];
const CALLS = [0, 100, 1000, 10_000];

// The range that holds a number: with the limits 0, 1 and 5, 3 is `2-5` and 9 is `6+`.
export function rangeOf(value: number, limits: readonly number[] = COUNTS): string {
  const at = limits.findIndex((limit) => value <= limit);
  const from = at === 0 ? 0 : (limits.at(at === -1 ? -1 : at - 1) ?? 0) + 1;
  if (at === -1) return `${from}+`;
  return from === limits[at] ? `${from}` : `${from}-${limits[at]}`;
}

// A model by its public name; `other` when the public model list does not have exactly this one, as a model of the
// person's own server or one they trained, whose name can hold anything.
export function publicModel(
  ref: ModelRef,
  providers: ReadonlyMap<string, string>,
  catalog: ModelCatalog | null,
): string {
  const provider = providers.get(ref.connectionId);
  return provider && catalog?.lists(provider, ref.model) ? `${provider}/${ref.model}` : 'other';
}

// How many times each word is there, as ranges.
function tally(words: readonly string[]): Record<string, string> {
  const counts = new Map<string, number>();
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  return Object.fromEntries([...counts].sort().map(([word, n]) => [word, rangeOf(n)]));
}

// How the Ideas page is set up and used: numbers only, nothing of an idea itself.
async function ideasReport(db: Db, row: SettingsRow, since: Date): Promise<AnalyticsReport['ideas']> {
  const saved = (await db.select({ ideas: spaces.ideas }).from(spaces)).map((space) => space.ideas);
  const settings = saved.map((own) => ({ ...IDEAS_DEFAULTS, ...own }));
  const [made] = await db
    .select({
      made: count(),
      seen: count(ideas.seenAt),
      used: sql<number>`count(*) filter (where ${ideas.state} = 'done')`.mapWith(Number),
      refused: sql<number>`count(*) filter (where ${ideas.state} = 'refused')`.mapWith(Number),
    })
    .from(ideas)
    .where(gte(ideas.createdAt, since));
  return {
    allowed: row.ideas?.off !== true,
    every: tally(settings.map(({ every }) => every)),
    range: tally(settings.map(({ range }) => range)),
    unchanged: rangeOf(saved.filter((own) => !own).length),
    sourcesOff: tally(settings.flatMap(({ sourcesOff }) => sourcesOff)),
    ownModel: rangeOf(settings.filter(({ model }) => model).length),
    last30Days: {
      made: rangeOf(made?.made ?? 0),
      seen: rangeOf(made?.seen ?? 0),
      used: rangeOf(made?.used ?? 0),
      refused: rangeOf(made?.refused ?? 0),
    },
  };
}

type Sources = {
  db: Db;
  config: Config;
  version: string;
  row: SettingsRow;
  effort: EffortSettings;
  models: ModelCatalog | null;
  plugins: PluginCatalogService;
};

// What this server tells Yana Cloud when analytics are on. Numbers are ranges, and only names that are public are sent:
// nothing that a person typed.
export async function analyticsReport(sources: Sources): Promise<AnalyticsReport> {
  const { db, config, row } = sources;
  const since = new Date(Date.now() - PEOPLE_DAYS * 24 * 60 * 60 * 1000);
  const total = async (table: typeof user | typeof spaces | typeof assistants | typeof groups) =>
    rangeOf((await db.select({ n: count() }).from(table))[0]?.n ?? 0);

  const connections = await db.select({ id: aiConnections.id, provider: aiConnections.provider }).from(aiConnections);
  const providers = new Map(connections.map(({ id, provider }) => [id, provider]));
  const known = (list: readonly { id: string }[], id: string) => (list.some((each) => each.id === id) ? id : 'other');
  const model = (ref: ModelRef) => publicModel(ref, providers, sources.models);

  const defaults = row.aiDefaults as Partial<AiDefaults>;
  const memory = row.memory as MemorySettings | null;
  const maker = (choice: AiDefaults['pictures'] = { kind: 'automatic' }) =>
    choice.kind === 'model' ? model(choice.model) : choice.kind;
  const { dictation, readAloud = { kind: 'automatic' } } = defaults;
  const reader = readAloud.kind === 'connection' ? providers.get(readAloud.connectionId) : readAloud.kind;

  const starts = sql<
    'schedule' | 'webhook' | 'page' | 'plugin' | 'place' | 'manual'
  >`case when ${routines.webhook} then 'webhook' when ${routines.watch} is not null then 'page'
    when ${routines.pluginCheck} is not null then 'plugin' when ${routines.placeEvent} is not null then 'place'
    when ${routines.date} is not null then 'schedule' else 'manual' end`;
  const routineRows = await db
    .select({ starts, n: count() })
    .from(routines)
    .where(eq(routines.done, false))
    .groupBy(starts);

  const pluginRows = await db
    .select({ kind: plugins.kind, source: plugins.source, address: pluginServers.address })
    .from(plugins)
    .leftJoin(pluginServers, eq(pluginServers.pluginId, plugins.id));
  const pluginIds = pluginRows.map(({ kind, source, address }) =>
    sources.plugins.idOf(kind === 'server' ? { server: address ?? '' } : { source }),
  );

  const recent = gte(aiUsage.createdAt, since);
  const [active] = await db
    .select({ n: countDistinct(aiUsage.userId) })
    .from(aiUsage)
    .where(recent);
  const callRows = await db
    .select({ kind: aiUsage.kind, n: count() })
    .from(aiUsage)
    .where(recent)
    .groupBy(aiUsage.kind);
  const languageRows = await db.selectDistinct({ language: user.language }).from(user).where(isNotNull(user.language));
  const phonesOn = async (platform: 'ios' | 'android') =>
    rangeOf(
      (
        await db
          .select({ n: count() })
          .from(phones)
          .where(and(eq(phones.platform, platform)))
      )[0]?.n ?? 0,
    );
  const disk = await statfs(config.FILES_DIR).catch(() => statfs('/'));

  return {
    format: 1,
    version: sources.version,
    install: config.YANA_INSTALL,
    processor: process.arch,
    cpus: rangeOf(availableParallelism(), CPUS),
    memoryGb: rangeOf(Math.round(totalmem() / GB), MEMORY),
    freeDiskGb: rangeOf(Math.floor((disk.bavail * disk.bsize) / GB), DISK),
    people: await total(user),
    activePeople: rangeOf(active?.n ?? 0),
    spaces: await total(spaces),
    assistants: await total(assistants),
    groups: await total(groups),
    routines: Object.fromEntries(routineRows.map((each) => [each.starts, rangeOf(each.n)])),
    aiProviders: [...new Set(connections.map(({ provider }) => known(PROVIDERS, provider)))].sort(),
    models: {
      ...(defaults.assistantModel && { assistant: model(defaults.assistantModel) }),
      // None of its own: the assistant model.
      ...(defaults.backgroundModel && { background: model(defaults.backgroundModel) }),
      judge: defaults.judgeModel ? model(defaults.judgeModel) : 'automatic',
      pictures: maker(defaults.pictures),
      videos: maker(defaults.videos),
      ...(dictation && { dictation: dictation.kind === 'model' ? model(dictation.model) : dictation.kind }),
      ...(memory?.mode === 'advanced' && {
        memory: model(memory.memoryModel),
        embedding: model(memory.embeddingModel),
      }),
    },
    plugins: [...new Set(pluginIds)].sort(),
    memory: memory?.mode ?? 'off',
    search: row.search ? known(SEARCH_ENGINES, (row.search as { engine: string }).engine) : 'off',
    readAloud: reader ?? 'other',
    effort: sources.effort.defaultLevel,
    highestEffort: sources.effort.highestLevel,
    computers: config.COMPUTERS_SECRET ? config.COMPUTERS_NETWORK : 'off',
    remoteAccess: (row.remote as { mode?: string } | null)?.mode ?? 'local',
    backups: (row.backups as { on?: boolean } | null)?.on === true,
    twoStepRequired: row.mfaRequired,
    languages: languageRows.flatMap(({ language }) => language ?? []).sort(),
    phones: { ios: await phonesOn('ios'), android: await phonesOn('android') },
    calls: Object.fromEntries(callRows.map(({ kind, n }) => [kind, rangeOf(n, CALLS)])),
    ideas: await ideasReport(db, row, since),
  };
}
