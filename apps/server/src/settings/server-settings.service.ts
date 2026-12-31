import { availableParallelism, totalmem } from 'node:os';
import type {
  MemorySettings,
  MemorySettingsInput,
  PluginSettingsInput,
  PluginSettingsView,
  SearchSettingsInput,
  SearchSettingsView,
  SearchTestResult,
} from '@app/contracts';
import {
  COMPUTER_SIZES,
  type ComputerSettings,
  type ComputerSettingsView,
  type ComputerSize,
  type ComputerSizeChoices,
  DEFAULT_COMPUTER_SETTINGS,
  EFFORT_FIELDS,
  EFFORT_LEVELS,
  type EffortField,
  type EffortLevel,
  type EffortSettings,
  YANA_EFFORT,
} from '@app/contracts';
import { SEARCH_ENGINES, type SearchSettings, SearchSettingsSchema, testSearch } from '@app/search';
import { say } from '@app/text';
import { Inject, Injectable } from '@nestjs/common';
import { AiService } from '../ai/ai.service';
import type { Config } from '../config';
import { BadRequestException } from '../errors';
import { problemOf } from '../http';
import { PluginCatalogService } from '../plugins/catalog';
import { checkGitHubKey } from '../plugins/github';
import { SetupService } from '../setup/setup.service';
import { CONFIG } from '../tokens';
import { GITHUB_KEY, SettingsStore } from './settings-store';

const searchKey = (engine: string) => `search.key.${engine}`;

type StoredSearch = Omit<SearchSettings, 'keys'>;

// The admin's defaults for memory and web search.
@Injectable()
export class ServerSettingsService {
  constructor(
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(SetupService) private readonly setup: SetupService,
    @Inject(PluginCatalogService) private readonly catalog: PluginCatalogService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async memory(): Promise<MemorySettings | null> {
    return (await this.settings.get()).memory as MemorySettings | null;
  }

  async saveMemory(input: MemorySettingsInput): Promise<void> {
    if (input.mode === 'advanced') {
      await this.ai.requireModel(input.memoryModel, 'models');
      await this.ai.requireModel(input.embeddingModel, 'embeddingModels');
      const test = await this.ai.testEmbedding(input.embeddingModel);
      if (!test.ok) throw new BadRequestException('settings.embeddingFailed', { reason: test });
      await this.settings.update({ memory: input });
    } else {
      await this.settings.update({ memory: { mode: input.mode } });
    }
    await this.setup.mark('memory', 'done');
  }

  async effort(): Promise<EffortSettings> {
    const stored = (await this.settings.get()).effort as StoredEffort | null;
    const levels = Object.fromEntries(
      EFFORT_LEVELS.map((level) => [level, { ...YANA_EFFORT[level], ...stored?.overrides[level] }]),
    ) as EffortSettings['levels'];
    return {
      defaultLevel: stored?.defaultLevel ?? 'balanced',
      highestLevel: stored?.highestLevel ?? 'thorough',
      levels,
    };
  }

  async effectiveEffort(choice: EffortLevel | null) {
    const settings = await this.effort();
    const chosen = choice ?? settings.defaultLevel;
    const level =
      EFFORT_LEVELS.indexOf(chosen) > EFFORT_LEVELS.indexOf(settings.highestLevel) ? settings.highestLevel : chosen;
    return { level, limits: settings.levels[level] };
  }

  async saveEffort(input: EffortSettings): Promise<void> {
    const overrides: StoredEffort['overrides'] = {};
    for (const level of EFFORT_LEVELS)
      for (const field of Object.keys(EFFORT_FIELDS) as EffortField[])
        if (input.levels[level][field] !== YANA_EFFORT[level][field])
          overrides[level] = { ...overrides[level], [field]: input.levels[level][field] };
    const stored: StoredEffort = { defaultLevel: input.defaultLevel, highestLevel: input.highestLevel, overrides };
    await this.settings.update({ effort: stored });
  }

  async computers(): Promise<ComputerSettingsView> {
    const stored = (await this.settings.get()).computers as Partial<ComputerSettings> | null;
    // Settings saved by an older release may hold fields that are gone (browser protection, disk).
    const { size, custom, sleepAfterMinutes } = { ...DEFAULT_COMPUTER_SETTINGS, ...stored };
    return {
      size,
      custom: custom ? { cpus: custom.cpus, memoryGb: custom.memoryGb } : null,
      sleepAfterMinutes,
      machine: machineLimits(),
      network: this.config.COMPUTERS_SECRET
        ? { mode: this.config.COMPUTERS_NETWORK, reason: this.config.COMPUTERS_NETWORK_REASON }
        : null,
    };
  }

  async saveComputers(input: ComputerSettings): Promise<void> {
    if (input.size === 'custom' && !input.custom) throw new BadRequestException('settings.chooseCpus');
    const machine = machineLimits();
    const size = sizeOf(input);
    if (size.cpus > machine.cpus || size.memoryGb > machine.memoryGb)
      throw new BadRequestException('settings.sizeTooBig', { count: machine.cpus, memory: machine.memoryGb });
    await this.settings.update({ computers: { ...input, custom: input.size === 'custom' ? input.custom : null } });
  }

  // The sizes an assistant's computer may have: the server's default, and each named size with what fits this server.
  // The admin's Custom size is offered only as the default.
  async computerSizes(): Promise<ComputerSizeChoices> {
    const settings = await this.computers();
    const named = (Object.keys(COMPUTER_SIZES) as (keyof typeof COMPUTER_SIZES)[]).map((size) => ({
      size: size as ComputerSize,
      ...COMPUTER_SIZES[size],
    }));
    return {
      default: settings.size === 'custom' && !settings.custom ? 'standard' : settings.size,
      defaultSpec: sizeOf(settings),
      sizes: named.map((each) => ({
        ...each,
        fits: each.cpus <= settings.machine.cpus && each.memoryGb <= settings.machine.memoryGb,
      })),
    };
  }

  // The CPUs and memory of an assistant's chosen size; null, or a size that is no longer there: the default.
  async computerSize(choice: ComputerSize | null): Promise<{ cpus: number; memoryGb: number }> {
    const settings = await this.computers();
    if (choice === 'custom') return settings.custom ?? sizeOf(settings);
    return choice ? COMPUTER_SIZES[choice] : sizeOf(settings);
  }

  async plugins(): Promise<PluginSettingsView> {
    const key = await this.settings.secret(GITHUB_KEY);
    const gitHubKey = !key ? 'none' : (await checkGitHubKey(key)) === 'refused' ? 'refused' : 'saved';
    return { catalog: !this.catalog.isOff(), gitHubKey };
  }

  // A key is saved once GitHub has taken it.
  async savePlugins(input: PluginSettingsInput): Promise<void> {
    if (input.gitHubKey) {
      const said = await checkGitHubKey(input.gitHubKey);
      if (said === 'refused') throw new BadRequestException('settings.gitHubRefuses');
      if (said === 'private') throw new BadRequestException('settings.gitHubPrivate');
      if (said === 'unknown') throw new BadRequestException('settings.gitHubUnknown');
    }
    if (input.gitHubKey !== undefined) await this.settings.setSecret(GITHUB_KEY, input.gitHubKey);
    if (input.catalog !== undefined) await this.catalog.turn(!input.catalog);
  }

  async search(): Promise<SearchSettingsView> {
    const stored = (await this.settings.get()).search as StoredSearch | null;
    const savedKeys: string[] = [];
    for (const engine of SEARCH_ENGINES)
      if (await this.settings.secret(searchKey(engine.id))) savedKeys.push(engine.id);
    return { engines: [...SEARCH_ENGINES], settings: stored ? { ...stored, savedKeys } : null };
  }

  // The saved search settings with their keys, as the web tools use them; null when search is not set up.
  async searchSettings(): Promise<SearchSettings | null> {
    const stored = (await this.settings.get()).search as StoredSearch | null;
    if (!stored) return null;
    const keys: Record<string, string> = {};
    for (const engine of SEARCH_ENGINES) {
      const key = engine.needsKey ? await this.settings.secret(searchKey(engine.id)) : null;
      if (key) keys[engine.id] = key;
    }
    const parsed = SearchSettingsSchema.safeParse({ ...stored, keys });
    return parsed.success ? parsed.data : null;
  }

  // The settings as the search package reads them, with the typed keys over the saved ones.
  private async resolve(input: SearchSettingsInput): Promise<SearchSettings> {
    const keys: Record<string, string> = {};
    for (const engine of SEARCH_ENGINES) {
      if (!engine.needsKey) continue;
      const key = input.keys[engine.id] || (await this.settings.secret(searchKey(engine.id)));
      if (key) keys[engine.id] = key;
    }
    const parsed = SearchSettingsSchema.safeParse({ ...input, keys });
    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      throw new BadRequestException(issue ? problemOf(issue) : say('settings.checkSearch'));
    }
    return parsed.data;
  }

  async testSearch(input: SearchSettingsInput): Promise<SearchTestResult> {
    return testSearch(await this.resolve(input));
  }

  async saveSearch(input: SearchSettingsInput): Promise<void> {
    const resolved = await this.resolve(input);
    const used = new Set([resolved.engine, resolved.backupEngine]);
    for (const engine of SEARCH_ENGINES) {
      if (!engine.needsKey) continue;
      const key = used.has(engine.id) ? resolved.keys[engine.id] : input.keys[engine.id];
      if (key) await this.settings.setSecret(searchKey(engine.id), key);
    }
    const { keys: _keys, ...stored } = resolved;
    await this.settings.update({ search: stored });
    await this.setup.mark('search', 'done');
  }

  // No web search, the AI's own included. The keys stay, for when it is turned on again.
  async turnSearchOff(): Promise<void> {
    await this.settings.update({ search: null });
    await this.setup.mark('search', 'later');
  }
}

type StoredEffort = {
  defaultLevel: EffortLevel;
  highestLevel: EffortLevel;
  // Only the numbers that differ from Yana's, so that a later release that improves a default reaches the numbers
  // nobody changed.
  overrides: Partial<Record<EffortLevel, Partial<Record<EffortField, number>>>>;
};

// Memory kept back for Yana itself and the system, out of what computers may use.
const RESERVED_MEMORY_GB = 2;

export function machineLimits() {
  const memory = totalmem() / 1024 ** 3 - RESERVED_MEMORY_GB;
  return { cpus: availableParallelism(), memoryGb: Math.max(0, Math.floor(memory * 2) / 2) };
}

export function sizeOf(settings: ComputerSettings) {
  return settings.size === 'custom' && settings.custom
    ? settings.custom
    : COMPUTER_SIZES[settings.size === 'custom' ? 'standard' : settings.size];
}
