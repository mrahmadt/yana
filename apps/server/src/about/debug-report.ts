import { statfs } from 'node:fs/promises';
import { availableParallelism, totalmem } from 'node:os';
import { PROVIDERS } from '@app/ai';
import {
  type AiDefaults,
  type BackupsView,
  COMPUTER_PROBLEMS,
  type DebugReport,
  DebugReportSchema,
  EFFORT_LEVELS,
  type MemorySettings,
  type ModelRef,
  PUBLIC_NAME,
  ROUTINE_FAILURES,
  type ToolCall,
  type UpdatesView,
} from '@app/contracts';
import { SEARCH_ENGINES } from '@app/search';
import { hasText } from '@app/text';
import { Inject, Injectable } from '@nestjs/common';
import { count, desc, eq } from 'drizzle-orm';
import { ModelCatalogService } from '../ai/model-catalog';
import { rangeOf } from '../analytics/report';
import { BackupsService } from '../backups/backups.service';
import type { Config } from '../config';
import type { Db } from '../db';
import {
  aiConnections,
  assistants,
  chats,
  computers,
  groups,
  messages,
  pluginServers,
  plugins,
  routineRuns,
  routines,
  user,
} from '../db/schema';
import { PluginCatalogService } from '../plugins/catalog';
import { failedStatus, recentErrors } from '../quiet-errors';
import { ServerSettingsService } from '../settings/server-settings.service';
import { SettingsStore } from '../settings/settings-store';
import { CONFIG, DB } from '../tokens';
import { UpdatesService } from '../updates/updates.service';
import { databaseVersion, system } from './machine';

const GB = 1024 ** 3;
const SHOWN = 20;

// The value when it is one of a fixed list, else `other`: what is stored is never copied into a report as it is.
const oneOf = <T extends string>(list: readonly T[], value: unknown): T | 'other' =>
  list.find((each) => each === value) ?? 'other';
const publicId = (list: readonly { id: string }[], id: unknown) => list.find((each) => each.id === id)?.id ?? 'custom';
const sorted = <T extends string>(items: T[]) => [...new Set(items)].sort();

// Builds the debug report from a fixed list of fields. It never reads a text that a person, an AI or a program wrote.
@Injectable()
export class DebugReportService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(ServerSettingsService) private readonly server: ServerSettingsService,
    @Inject(UpdatesService) private readonly updates: UpdatesService,
    @Inject(BackupsService) private readonly backups: BackupsService,
    @Inject(ModelCatalogService) private readonly models: ModelCatalogService,
    @Inject(PluginCatalogService) private readonly catalog: PluginCatalogService,
  ) {}

  async report(): Promise<DebugReport> {
    const [row, effort, updates, backups, connections] = await Promise.all([
      this.settings.get(),
      this.server.effort(),
      this.updates.view(),
      this.backups.view(),
      this.db.select({ id: aiConnections.id, provider: aiConnections.provider }).from(aiConnections),
    ]);
    const providers = new Map(connections.map(({ id, provider }) => [id, publicId(PROVIDERS, provider)]));
    return DebugReportSchema.parse({
      at: new Date().toISOString(),
      version: updates.version,
      install: this.config.YANA_INSTALL,
      commit: this.config.YANA_COMMIT || null,
      lastUpdate: lastUpdate(updates.run),
      server: await this.machine(),
      ai: this.ai(row.aiDefaults as Partial<AiDefaults>, row.memory as MemorySettings | null, providers),
      setup: {
        memory: oneOf(['off', 'basic', 'advanced'], (row.memory as MemorySettings | null)?.mode ?? 'off'),
        search: row.search ? publicId(SEARCH_ENGINES, (row.search as { engine?: string }).engine) : 'off',
        effort: oneOf(EFFORT_LEVELS, effort.defaultLevel),
        plugins: await this.plugins(),
        remoteAccess: oneOf(['local', 'cloud', 'custom'], (row.remote as { mode?: string } | null)?.mode ?? 'local'),
      },
      computers: await this.computers(),
      backups: { on: backups.on, last: lastBackup(backups) },
      size: {
        people: await this.total(user),
        assistants: await this.total(assistants),
        groups: await this.total(groups),
        routines: await this.total(routines),
      },
      errors: recentErrors,
      failedReplies: await this.failedReplies(providers),
      failedRuns: await this.failedRuns(),
    } satisfies DebugReport);
  }

  private async total(table: typeof user | typeof assistants | typeof groups | typeof routines): Promise<string> {
    return rangeOf((await this.db.select({ n: count() }).from(table))[0]?.n ?? 0);
  }

  private async machine(): Promise<DebugReport['server']> {
    const { os, processor } = system();
    const disk = await statfs(this.config.FILES_DIR)
      .catch(() => statfs('/'))
      .catch(() => null);
    const database = await databaseVersion(this.db);
    return {
      os: oneOf(['Linux', 'macOS', 'Windows'], os),
      processor: oneOf(['x86-64', 'ARM64'], processor),
      cpus: availableParallelism(),
      memoryGb: Math.round(totalmem() / GB),
      upMinutes: Math.floor(process.uptime() / 60),
      freeDiskGb: disk && Math.floor((disk.bavail * disk.bsize) / GB),
      database: /^PostgreSQL \d+(\.\d+)?$/.test(database) ? database : null,
    };
  }

  // A model by its public name; `custom` when the public model list does not have exactly this one.
  private model(connectionId: string, id: string, providers: ReadonlyMap<string, string>): string {
    const provider = providers.get(connectionId);
    if (!provider || provider === 'custom') return 'custom';
    const name = `${provider}/${id}`;
    return this.models.current()?.lists(provider, id) && PUBLIC_NAME.test(name) ? name : `${provider}/custom`;
  }

  private ai(
    defaults: Partial<AiDefaults>,
    memory: MemorySettings | null,
    providers: ReadonlyMap<string, string>,
  ): DebugReport['ai'] {
    const model = (ref: ModelRef) => this.model(ref.connectionId, ref.model, providers);
    const { assistantModel, backgroundModel, dictation, readAloud } = defaults;
    const maker = (choice: AiDefaults['pictures'] = { kind: 'automatic' }) =>
      choice.kind === 'model' ? model(choice.model) : oneOf(['automatic', 'off'], choice.kind);
    return {
      providers: sorted([...providers.values()]),
      chat: assistantModel ? model(assistantModel) : 'none',
      background: backgroundModel ? model(backgroundModel) : 'same-as-chat',
      dictation: !dictation
        ? 'none'
        : dictation.kind === 'model'
          ? model(dictation.model)
          : oneOf(['device'], dictation.kind),
      readAloud:
        readAloud?.kind === 'connection'
          ? (providers.get(readAloud.connectionId) ?? 'custom')
          : oneOf(['automatic', 'off', 'device'], readAloud?.kind ?? 'automatic'),
      pictures: maker(defaults.pictures),
      videos: maker(defaults.videos),
      embedding: memory?.mode === 'advanced' ? model(memory.embeddingModel) : 'none',
    };
  }

  private async plugins(): Promise<string[]> {
    const rows = await this.db
      .select({ kind: plugins.kind, source: plugins.source, address: pluginServers.address })
      .from(plugins)
      .leftJoin(pluginServers, eq(pluginServers.pluginId, plugins.id));
    return sorted(
      rows.map(({ kind, source, address }) => {
        const id = this.catalog.idOf(kind === 'server' ? { server: address ?? '' } : { source });
        return id === 'other' || !PUBLIC_NAME.test(id) ? 'custom' : id;
      }),
    );
  }

  private async computers(): Promise<DebugReport['computers']> {
    const rows = await this.db
      .select({ state: computers.state, code: computers.problemCode, n: count() })
      .from(computers)
      .groupBy(computers.state, computers.problemCode);
    const having = (state: string) => rows.filter((each) => each.state === state);
    const sum = (state: string) => rangeOf(having(state).reduce((all, { n }) => all + n, 0));
    return {
      on: this.config.COMPUTERS_SECRET !== '',
      network: this.config.COMPUTERS_NETWORK,
      ready: sum('ready'),
      problem: sum('problem'),
      problems: sorted(having('problem').map(({ code }) => oneOf(COMPUTER_PROBLEMS, code))),
    };
  }

  // Why and with which model, never whose or in which chat.
  private async failedReplies(providers: ReadonlyMap<string, string>): Promise<DebugReport['failedReplies']> {
    const rows = await this.db
      .select({
        at: messages.createdAt,
        endedAt: messages.endedAt,
        key: messages.errorKey,
        values: messages.errorValues,
        model: messages.model,
        attempt: messages.attempt,
        tools: messages.tools,
        groupId: chats.groupId,
      })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(eq(messages.status, 'failed'))
      .orderBy(desc(messages.createdAt), desc(messages.seq))
      .limit(SHOWN);
    return rows.map(({ at, endedAt, key, values, model, attempt, tools, groupId }) => {
      // `connectionId:model`; a model's own name can have a colon.
      const [connectionId = '', ...rest] = (model ?? '').split(':');
      const tool = (tools as ToolCall[]).at(-1);
      return {
        at: (endedAt ?? at).toISOString(),
        code: key && hasText(key) ? key : 'other',
        model: this.model(connectionId, rest.join(':'), providers),
        status: failedStatus(values?.status),
        chat: groupId ? ('group' as const) : ('single' as const),
        attempt,
        // Try again and Keep going keep the time of the first try.
        seconds: endedAt && attempt === 1 ? Math.max(0, Math.round((endedAt.getTime() - at.getTime()) / 1000)) : null,
        tool: tool ? toolKind(tool.name) : null,
      };
    });
  }

  // Why, never of which routine.
  private async failedRuns(): Promise<DebugReport['failedRuns']> {
    const rows = await this.db
      .select({
        at: routineRuns.firedAt,
        endedAt: routineRuns.finishedAt,
        code: routineRuns.failure,
        attempts: routineRuns.attempts,
      })
      .from(routineRuns)
      .where(eq(routineRuns.status, 'failed'))
      .orderBy(desc(routineRuns.firedAt))
      .limit(SHOWN);
    return rows.map(({ at, endedAt, code, attempts }) => ({
      at: (endedAt ?? at).toISOString(),
      code: oneOf(ROUTINE_FAILURES, code),
      tries: attempts + 1,
    }));
  }
}

// The kind of a tool by the start of its name. A plugin's own tool is `<plugin>__<tool>`.
function toolKind(name: string): NonNullable<DebugReport['failedReplies'][number]['tool']> {
  if (name.includes('__') || /^(server_tool|plugin_|load_skill)/.test(name)) return 'plugins';
  if (/^(web_|google_search)/.test(name)) return 'web';
  if (name.startsWith('browser_')) return 'browser';
  if (/^(computer_|screen_|server_run)/.test(name)) return 'computer';
  if (/^files?_/.test(name)) return 'files';
  if (name.startsWith('vault_')) return 'vault';
  if (/^(memory_|chat_search|remember|learned)/.test(name)) return 'memory';
  if (name.startsWith('generate_')) return 'media';
  if (name.startsWith('ask_')) return 'ask';
  if (/^(places?_|current_location)/.test(name)) return 'places';
  return 'other';
}

const lastUpdate = (run: UpdatesView['run']): DebugReport['lastUpdate'] =>
  !run ? 'none' : run.state === 'ended' ? run.result : run.state;

function lastBackup({ failure, attention, backups }: BackupsView): DebugReport['backups']['last'] {
  if (failure) return oneOf(['space', 'folder', 'interrupted', 'failed'], failure.reason);
  if (!backups.some((each) => !each.beforeRestore)) return 'none';
  return attention ? 'incomplete' : 'worked';
}
