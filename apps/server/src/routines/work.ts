import type { ChatMessage, Personality } from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import { durableReply, savedOnce } from '../chat/durable';
import { instructionsFor, recallBlock, stampOf } from '../chat/instructions';
import { outputShare, rawMessage, rawTokens, roomOf, UNCALIBRATED } from '../chat/size';
import { addSource, modelTools, toolFailed, toolsTextOf } from '../chat/tools';
import { AllowedAddresses, addressesIn } from '../chat/web-addresses';
import { webTools } from '../chat/web-tools';
import type { Config } from '../config';
import type { Db } from '../db';
import { assistants, type routines, spaces, user } from '../db/schema';
import { memorySearch } from '../memory/advanced-tools';
import { FactsService, factLine } from '../memory/facts';
import { MemoryService } from '../memory/memory.service';
import { charsOf, NOTES_MAX_CHARS } from '../memory/notes';
import { kindOf } from '../quiet-errors';
import { ServerSettingsService } from '../settings/server-settings.service';
import { CONFIG, DB } from '../tokens';

type Task = typeof routines.$inferSelect;
const cost = (text: string) => rawTokens(text) * UNCALIBRATED;

// Only the saved instruction goes into the conversation. This works before a first chat exists and
// shares neither the chat's current tools nor its history, cancellation or context calibration.
@Injectable()
export class RoutineWork {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(ServerSettingsService) private readonly settings: ServerSettingsService,
    @Inject(MemoryService) private readonly memory: MemoryService,
    @Inject(FactsService) private readonly facts: FactsService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private async input(task: Task, runId: string, now: Date, zone: string, signal: AbortSignal) {
    const [owner] = await this.db
      .select({
        assistant: assistants,
        space: spaces.name,
        spaceAboutYou: spaces.aboutYou,
        name: user.name,
        aboutYou: user.aboutYou,
      })
      .from(assistants)
      .innerJoin(spaces, and(eq(spaces.id, assistants.spaceId), eq(spaces.userId, task.userId)))
      .innerJoin(user, eq(user.id, assistants.userId))
      .where(and(eq(assistants.id, task.assistantId), eq(assistants.userId, task.userId)));
    if (!owner) throw new Error('Assistant missing');
    const { assistant, space, spaceAboutYou, aboutYou } = owner;
    const person = owner.name.trim().split(/\s+/)[0] || 'the person';
    const ref = (await this.ai.assistantModels(assistant.id)).reply;
    if (!ref) throw new Error('Model missing');
    const { limits } = await this.settings.effectiveEffort(assistant.effortLevel);
    const { window, maxOutput } = await this.ai.windowOf(ref);
    signal.throwIfAborted();
    const memory = await this.memory.forWork(assistant.id, task.message, { routineId: task.id, routineRunId: runId });
    const system = (web: boolean) =>
      instructionsFor({
        assistant: {
          name: assistant.name,
          personality: assistant.personality as Personality | null,
          instructions: assistant.instructions,
        },
        person,
        space,
        aboutYou,
        spaceAboutYou,
        now,
        zone,
        web,
        work: true,
        addressRule: this.config.WEB_ADDRESS_RULE !== 'off',
        memory: !memory
          ? undefined
          : memory.kind === 'basic'
            ? {
                kind: 'basic',
                canSave: false,
                notes: memory.notes,
                used: `${charsOf(memory.notes.trim())} of ${NOTES_MAX_CHARS} characters`,
              }
            : { kind: 'advanced', canSave: false },
      });
    const facts = memory?.kind === 'advanced' ? recallBlock(person, memory.recalled.map(factLine)) : '';
    return {
      ref,
      system: system(true),
      systemWithoutTools: system(false),
      advanced: memory?.kind === 'advanced',
      content: `${stampOf(now, zone)}\n${task.message}${facts ? `\n\n${facts}` : ''}`,
      room: roomOf(window, maxOutput),
      maxOutputTokens: outputShare(window, maxOutput),
      effort: {
        turns: limits.routineTurns,
        callsPerTurn: limits.callsPerTurn,
        stuckRepeats: limits.stuckRepeats,
        stuckFailedTurns: limits.stuckFailedTurns,
      },
    };
  }

  async perform(task: Task, runId: string, now: Date, zone: string, signal: AbortSignal) {
    // Only the choice goes in the checkpoint. Secrets and provider objects are loaded on this server.
    const settings = await this.settings.searchSettings();
    let own: Record<string, unknown> | null = null;
    const input = await savedOnce('task', async () => {
      try {
        const prepared = await this.input(task, runId, now, zone, signal);
        if (settings?.useModelSearch)
          own = await this.ai.ownSearchFor(prepared.ref, prepared.effort.callsPerTurn).catch(() => null);
        return { ...prepared, engine: !!settings, nativeSearch: own !== null };
      } catch (error) {
        throw new Error(`Could not prepare routine: ${kindOf(error)}`);
      }
    });
    signal.throwIfAborted();
    const { ref, system, systemWithoutTools, room, content, effort, maxOutputTokens } = input;
    const run = { routineId: task.id, routineRunId: runId };
    if (input.nativeSearch && !own) own = await this.ai.ownSearchFor(ref, effort.callsPerTurn, true).catch(() => null);
    const addresses = new AllowedAddresses();
    for (const url of addressesIn(task.message)) addresses.add(url);
    const sources: ChatMessage['sources'] = [];
    const cite = (source: { url: string; title: string }) => {
      addresses.add(source.url);
      if (addresses.find(source.url)) addSource(sources, source);
    };
    let pageRoom = 0;
    const offered = {
      ...webTools({
        settings: input.engine ? settings : null,
        maxChars: () => Math.max(100, Math.floor(pageRoom / 4)),
        used: (text) => {
          pageRoom = Math.max(0, pageRoom - rawTokens(text) * 4);
        },
        ...(this.config.WEB_ADDRESS_RULE !== 'off' && { allowed: async (url: string) => addresses.find(url) }),
        allowAddress: this.config.WEB_ALLOW_LOOPBACK ? (address) => address === '127.0.0.1' : undefined,
      }),
      ...(input.advanced && { memory_search: memorySearch(this.facts, task.assistantId, run) }),
    };
    const description = toolsTextOf(offered);
    const estimate = rawTokens(system) + rawMessage(content) + rawTokens(description);
    const left = room - estimate * UNCALIBRATED;
    if (left < 0) throw new Error('Task too long');
    pageRoom = Math.max(400, Math.floor(left / 2 / UNCALIBRATED) * 4);
    const tools = modelTools(offered, {
      signal,
      callsPerTurn: effort.callsPerTurn,
      // Called when giving a result back to the model, including a replayed search.
      read: (outcome) => {
        if (outcome.status === 'done') for (const link of outcome.links ?? []) cite(link);
      },
    });
    signal.throwIfAborted();
    const stream = this.ai.streamReply(
      ref,
      {
        system,
        systemWithoutTools,
        messages: [{ role: 'user', content, keep: true }],
        tools,
        callIds: [],
        durable: durableReply,
        maxOutputTokens,
        fit: { room: room - cost(description), size: cost },
        ...(own && { ownSearch: { tools: own, replaces: ['web_search'] } }),
        effort: {
          ...effort,
          failed: toolFailed,
          lastLine: 'This is the final step. Give the finished result now. Say plainly what could not be verified.',
        },
      },
      signal,
      { kind: 'routine', userId: task.userId, assistantId: task.assistantId, workflowId: runId, estimate, ...run },
    );
    // Only a finished answer belongs in chat. A progress sentence before a tool is not a result.
    let text = '';
    let turn = '';
    let called = false;
    for await (const part of stream) {
      signal.throwIfAborted();
      if (part.type === 'text') turn += part.text;
      else if (part.type === 'tool-call' && !part.own) called = true;
      else if (part.type === 'usage') {
        text = called ? '' : turn;
        turn = '';
        called = false;
      } else if (part.type === 'source') cite(part);
      else if (part.type === 'own-search-refused') this.ai.ownSearchRefused(ref);
    }
    if (!text.trim()) throw new Error('No routine result');
    return { text, sources };
  }
}
