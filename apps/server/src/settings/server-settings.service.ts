import { availableParallelism, totalmem } from 'node:os';
import type {
  MemorySettings,
  MemorySettingsInput,
  SearchSettingsInput,
  SearchSettingsView,
  SearchTestResult,
} from '@app/contracts';
import {
  COMPUTER_SIZES,
  type ComputerSettings,
  type ComputerSettingsView,
  DEFAULT_COMPUTER_SETTINGS,
  EFFORT_FIELDS,
  EFFORT_LEVELS,
  type EffortField,
  type EffortLevel,
  type EffortSettings,
  YANA_EFFORT,
} from '@app/contracts';
import { SEARCH_ENGINES, type SearchSettings, SearchSettingsSchema, testSearch } from '@app/search';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { AiService } from '../ai/ai.service';
import { SetupService } from '../setup/setup.service';
import { SettingsStore } from './settings-store';

const MEM0_KEY = 'memory.mem0.apiKey';
const searchKey = (engine: string) => `search.key.${engine}`;

type StoredSearch = Omit<SearchSettings, 'keys'>;

// The admin's defaults for memory and web search.
@Injectable()
export class ServerSettingsService {
  constructor(
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(SetupService) private readonly setup: SetupService,
  ) {}

  async memory(): Promise<MemorySettings | null> {
    const stored = (await this.settings.get()).memory as MemorySettings | null;
    if (stored?.mode === 'mem0') return { ...stored, hasKey: (await this.settings.secret(MEM0_KEY)) !== null };
    return stored;
  }

  async saveMemory(input: MemorySettingsInput): Promise<void> {
    if (input.mode === 'advanced') {
      await this.ai.requireModel(input.memoryModel, 'models');
      await this.ai.requireModel(input.embeddingModel, 'embeddingModels');
      const test = await this.ai.testEmbedding(input.embeddingModel);
      if (!test.ok) throw new BadRequestException(`The embedding model did not work: ${test.message}`);
      await this.settings.update({ memory: input });
    } else if (input.mode === 'mem0') {
      const apiKey = input.apiKey || (await this.settings.secret(MEM0_KEY));
      if (!apiKey) throw new BadRequestException('Enter the Mem0 API key');
      await checkMem0(input.url, apiKey, input.namespace);
      await this.settings.setSecret(MEM0_KEY, apiKey);
      await this.settings.update({ memory: { mode: 'mem0', url: input.url, namespace: input.namespace } });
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
    return { ...DEFAULT_COMPUTER_SETTINGS, ...stored, machine: machineLimits() };
  }

  async saveComputers(input: ComputerSettings): Promise<void> {
    if (input.size === 'custom' && !input.custom) throw new BadRequestException('Choose the CPUs, memory and disk');
    const machine = machineLimits();
    const size = sizeOf(input);
    if (size.cpus > machine.cpus || size.memoryGb > machine.memoryGb)
      throw new BadRequestException(
        `This server has ${machine.cpus} CPUs and ${machine.memoryGb} GB of memory for computers. Choose a smaller size.`,
      );
    await this.settings.update({ computers: { ...input, custom: input.size === 'custom' ? input.custom : null } });
  }

  async search(): Promise<SearchSettingsView> {
    const stored = (await this.settings.get()).search as StoredSearch | null;
    const savedKeys: string[] = [];
    for (const engine of SEARCH_ENGINES)
      if (await this.settings.secret(searchKey(engine.id))) savedKeys.push(engine.id);
    return { engines: [...SEARCH_ENGINES], settings: stored ? { ...stored, savedKeys } : null };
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
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Check the search settings');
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

// Lists the memories of a check scope: it proves the address, the key and the server's answer, and writes nothing.
async function checkMem0(url: string, apiKey: string, namespace: string): Promise<void> {
  const target = new URL('memories', `${url.replace(/\/$/, '')}/`);
  target.searchParams.set('user_id', `${namespace}-connection-check`);
  target.searchParams.set('top_k', '1');
  let response: Response;
  try {
    response = await fetch(target, {
      headers: { 'X-API-Key': apiKey },
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    });
  } catch {
    throw new BadRequestException('Yana could not reach the Mem0 server. Check the address.');
  }
  await response.body?.cancel();
  if (response.status === 401 || response.status === 403) throw new BadRequestException('Mem0 refused the API key.');
  if (!response.ok) throw new BadRequestException(`The Mem0 server answered with an error (HTTP ${response.status}).`);
}
