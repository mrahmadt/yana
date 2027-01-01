import { createHash, randomUUID } from 'node:crypto';
import {
  AiError,
  type ChatGptAttempt,
  type CopilotAttempt,
  type Credential,
  effortLevelsFor,
  embedTexts,
  fetchVideo,
  finishChatGptSignIn,
  type GeneratedReply,
  generateReply,
  type ListedModel,
  leaveVideo,
  listModels,
  listVoices,
  type MadePicture,
  makePicture,
  modelKey,
  ownSearchTools,
  PICTURE_MODELS,
  type PictureShape,
  PROVIDERS,
  pollCopilotSignIn,
  priceUsage,
  type ReplyPart,
  SPEECH_PROVIDERS,
  serverWindow,
  speak,
  speechModelOf,
  startChatGptSignIn,
  startCopilotSignIn,
  startVideo,
  streamReply,
  TRUSTED_JUDGE_MODELS,
  takesPdf,
  takesToolImages,
  testEmbedding,
  testModel,
  transcribe,
  type Usage,
  VIDEO_MODELS,
  type VideoRequest,
  type VideoState,
  vendorRoute,
  videoState,
} from '@app/ai';
import {
  type AddConnection,
  type AiDefaults,
  type AiDefaultsView,
  type ApprovalMode,
  type Connection,
  type CopilotPoll,
  isLocalSite,
  type MemorySettings,
  type Model,
  type ModelRef,
  type ModelTestResult,
  type ReadAloudView,
  type SpeechModel,
  speechPieces,
  type Voice,
  type VoiceChoice,
} from '@app/contracts';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { multiplierOf, UNCALIBRATED } from '../chat/size';
import type { Db } from '../db';
import { aiConnections, aiUsage, assistants, messages, speechCache, type UsageCost, voiceUsage } from '../db/schema';
import { BadRequestException, NotFoundException } from '../errors';
import { noteError } from '../quiet-errors';
import type { SecretBox } from '../secret-box';
import { SettingsStore } from '../settings/settings-store';
import { SetupService } from '../setup/setup.service';
import { DB, SECRET_BOX } from '../tokens';
import { aiErrorSaid } from './errors';
import { m4aDuration } from './m4a';
import { ModelCatalogService } from './model-catalog';

type Row = typeof aiConnections.$inferSelect;

// The company behind a product whose name is not the company's.
const COMPANIES: Record<string, string> = { chatgpt: 'OpenAI', 'github-copilot': 'GitHub' };
const companyOf = (provider: string) =>
  COMPANIES[provider] ?? PROVIDERS.find((item) => item.id === provider)?.label ?? provider;
const isThisMachine = (host: string) => /(^|\.)localhost$|^127\.|^\[::1\]$/.test(host);

// What a model call is for, and whose, as its usage row records it.
export type UsageMeta = {
  kind: (typeof aiUsage.$inferInsert)['kind'];
  userId?: string | null;
  assistantId?: string | null;
  // The space of a call that is for no assistant, as the ideas of a space.
  spaceId?: string | null;
  chatId?: string | null;
  messageId?: string | null;
  attempt?: number | null;
  workflowId?: string | null;
  routineId?: string;
  routineRunId?: string;
  // What the pictures of the first call count, apart from `estimate`.
  images?: number;
};

// The size of a model's context window that Yana counts, in tokens, and the most it may write when the catalog says.
export type ModelWindow = { window: number; maxOutput: number | null };
// A window that nothing tells: what a local server holds safely. A refusal for length, or the admin, corrects it.
export const UNKNOWN_WINDOW = 32_000;
// How long Yana waits before it asks the person's own server again what window a model has.
const ASK_WINDOW_MS = 60_000;
// A model's limits beyond its list: learned from a refusal for length, and entered by the admin for their own server;
// `loaded`: what their own server says it gave the model, while the model is in its memory;
// `noImages`: the provider refused a picture, saying the model takes none; `noToolImages`: it refused one in a tool's
// result (both forgotten when the list is refreshed).
// `noPdf` and `noToolPdf`: the same for a PDF as itself.
type Limits = Record<
  string,
  {
    learned?: number;
    entered?: number;
    loaded?: number;
    noImages?: boolean;
    noToolImages?: boolean;
    noPdf?: boolean;
    noToolPdf?: boolean;
  }
>;
type Pending<T> = { attempt: T; expiresAt: number };

const ATTEMPT_LIFETIME_MS = 20 * 60 * 1000;
// Read aloud's sound is kept for a day.
// A voice takes about a second for each 100 characters, and the page plays a piece only when it is whole: the first ones
// are short, and each is read for longer than the next one takes. Google's sound of 2,000 characters is too large.
const SPEECH_FIRST = [150, 400];
const SPEECH_PIECE = 1000;
const SPEECH_KEPT_SINCE = sql`now() - interval '1 day'`;
// A connection's voices are asked for again after an hour.
const VOICES_KEPT_MS = 60 * 60 * 1000;
const NOT_OFFERED = 'ai.voiceNotOffered';
const SAMPLE = 'Hello! This is how I sound when I read a reply aloud.';
// A stable ID for this server, which OpenAI's sign-in asks for.
const HOST_ID = 'chatgpt.hostId';

type ModelList = 'models' | 'embeddingModels' | 'transcriptionModels' | 'imageModels' | 'videoModels';

const plain = (model: ListedModel): Model => ({
  id: model.id,
  name: model.name,
  contextWindow: model.contextWindow,
  efforts: [],
});

// The window of a model on the person's own server: what the admin entered, else the server's list, else what it gave the
// loaded model; never more than a refusal named. Null when nothing tells.
function ownWindow(model: ListedModel | undefined, limits: Limits[string] = {}): number | null {
  const known = limits.entered ?? model?.contextWindow ?? limits.loaded ?? null;
  return known !== null && limits.learned !== undefined
    ? Math.min(known, limits.learned)
    : (known ?? limits.learned ?? null);
}

// Whether the admin turned a chat model of a connection off.
const isOff = (row: Pick<Row, 'disabledModels'>, model: string) => (row.disabledModels as string[]).includes(model);

// The server's AI connections. Only the admin adds them, and every user's assistants use them.
@Injectable()
export class AiService implements OnApplicationBootstrap {
  private readonly chatgpt = new Map<string, Pending<ChatGptAttempt>>();
  private readonly copilot = new Map<string, Pending<CopilotAttempt>>();
  // Each connection's voices, which are long lists (Google's has some 2,000).
  private readonly voices = new Map<string, { voices: Voice[]; at: number }>();

  private readonly logger = new Logger('AI');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(SetupService) private readonly setup: SetupService,
    @Inject(ModelCatalogService) private readonly catalog: ModelCatalogService,
  ) {}

  // Connections from before pictures, or from before videos, get those models once, in the background; one that does not
  // answer is asked again at the next start.
  onApplicationBootstrap(): void {
    void this.fillMakers().catch((error) =>
      this.logger.warn(`Image and video models were not read: ${noteError('ai', error)}`),
    );
  }

  private async fillMakers(): Promise<void> {
    for (const [kind, list] of [
      ['image', 'imageModels'],
      ['video', 'videoModels'],
    ] as const) {
      const rows = await this.db
        .select({ id: aiConnections.id })
        .from(aiConnections)
        .where(isNull(aiConnections[list]));
      for (const { id } of rows) {
        const { credential, save } = await this.credential(id);
        const models = await listModels(credential(), kind, { onCredentialChange: save }).catch(() => null);
        if (models)
          await this.db
            .update(aiConnections)
            .set({ [list]: models })
            .where(eq(aiConnections.id, id));
      }
    }
  }

  // A connection as the apps see it: its chat models with the effort levels that each accepts, and apart from them the
  // ones that the admin turned off.
  private view(row: Row): Connection {
    const catalog = this.catalog.current();
    const chat = (row.models as ListedModel[]).map((model) => ({
      ...plain(model),
      // On the person's own server, the size that Yana counts.
      contextWindow:
        row.provider === 'openai-compatible' ? ownWindow(model, (row.limits as Limits)[model.id]) : model.contextWindow,
      efforts: effortLevelsFor(model, row.provider, catalog),
    }));
    return {
      id: row.id,
      provider: row.provider,
      providerLabel: PROVIDERS.find((item) => item.id === row.provider)?.label ?? row.provider,
      label: row.label,
      baseUrl: row.baseUrl,
      enabled: row.enabled,
      models: chat.filter((model) => !isOff(row, model.id)),
      disabledModels: chat.filter((model) => isOff(row, model.id)),
      embeddingModels: (row.embeddingModels as ListedModel[]).map(plain),
      transcriptionModels: (row.transcriptionModels as ListedModel[]).map(plain),
      imageModels: ((row.imageModels ?? []) as ListedModel[]).map(plain),
      videoModels: ((row.videoModels ?? []) as ListedModel[]).map(plain),
      speech: SPEECH_PROVIDERS.includes(row.provider),
    };
  }

  providers() {
    return PROVIDERS;
  }

  // The connections that are on: the only ones that offer models.
  async list(): Promise<Connection[]> {
    return (await this.all()).filter((connection) => connection.enabled);
  }

  // Every connection, for the admin's page.
  async all(): Promise<Connection[]> {
    const rows = await this.db.select().from(aiConnections).orderBy(asc(aiConnections.createdAt));
    return rows.map((row) => this.view(row));
  }

  async add(input: AddConnection): Promise<Connection> {
    const provider = PROVIDERS.find((item) => item.id === input.provider);
    if (!provider || provider.kind === 'subscription') throw new BadRequestException('ai.chooseProvider');
    if (provider.kind === 'api_key' && !input.apiKey) throw new BadRequestException('ai.enterKey');
    if (provider.kind === 'server' && !input.baseUrl) throw new BadRequestException('ai.enterServer');
    const credential: Credential = {
      provider: provider.id,
      ...(input.apiKey ? { apiKey: input.apiKey } : {}),
      ...(provider.kind === 'server' && input.baseUrl ? { baseUrl: input.baseUrl } : {}),
    };
    const label =
      input.label || (provider.kind === 'server' && input.baseUrl ? new URL(input.baseUrl).host : provider.label);
    return this.save(credential, label, provider.kind === 'server' ? (input.baseUrl ?? null) : null);
  }

  // Lists the models to check the credential, then saves the connection.
  private async save(credential: Credential, label: string, baseUrl: string | null): Promise<Connection> {
    let current = credential;
    const onCredentialChange = (next: Credential) => {
      current = next;
    };
    let models: ListedModel[];
    try {
      models = await listModels(current, 'chat', { onCredentialChange });
    } catch (error) {
      throw new BadRequestException(aiErrorSaid(error));
    }
    if (models.length === 0) throw new BadRequestException('ai.noChatModels');
    const embeddingModels = await listModels(current, 'embedding', { onCredentialChange }).catch(() => []);
    const transcriptionModels = await listModels(current, 'transcription', { onCredentialChange }).catch(() => []);
    const imageModels = await listModels(current, 'image', { onCredentialChange }).catch(() => null);
    const videoModels = await listModels(current, 'video', { onCredentialChange }).catch(() => null);
    const [row] = await this.db
      .insert(aiConnections)
      .values({
        provider: current.provider,
        label,
        baseUrl,
        credential: this.box.sealJson(current),
        models,
        embeddingModels,
        transcriptionModels,
        imageModels,
        videoModels,
      })
      .returning();
    if (!row) throw new Error('The connection was not saved');
    return this.view(row);
  }

  async remove(id: string): Promise<void> {
    await this.db.delete(aiConnections).where(eq(aiConnections.id, id));
    this.voices.delete(id);
    // Assistants that chose one of its models go back to the server's default.
    await this.db.update(assistants).set({ model: null }).where(sql`${assistants.model} ->> 'connectionId' = ${id}`);
    await this.db
      .update(assistants)
      .set({ backgroundModel: null })
      .where(sql`${assistants.backgroundModel} ->> 'connectionId' = ${id}`);
    // Choices that used the connection go back to their defaults; without the assistant model, AI needs setting up.
    const defaults = (await this.settings.get()).aiDefaults as Partial<AiDefaults>;
    if (!defaults.assistantModel) return;
    if (defaults.assistantModel.connectionId === id) {
      await this.settings.update({ aiDefaults: {} });
      await this.setup.mark('ai', 'pending');
      return;
    }
    const uses = (ref: ModelRef | null | undefined) => ref?.connectionId === id;
    await this.settings.update({
      aiDefaults: {
        ...defaults,
        backgroundModel: uses(defaults.backgroundModel) ? null : (defaults.backgroundModel ?? null),
        judgeModel: uses(defaults.judgeModel) ? null : (defaults.judgeModel ?? null),
        dictation:
          defaults.dictation?.kind === 'model' && uses(defaults.dictation.model)
            ? { kind: 'device' }
            : defaults.dictation,
        readAloud: await this.readAloudWithout(id, defaults.readAloud),
        pictures:
          defaults.pictures?.kind === 'model' && uses(defaults.pictures.model)
            ? { kind: 'automatic' }
            : defaults.pictures,
        videos:
          defaults.videos?.kind === 'model' && uses(defaults.videos.model) ? { kind: 'automatic' } : defaults.videos,
      },
    });
  }

  // Read aloud once a connection is gone, or (null) on again: a choice of it goes back to Automatic, and a default voice that the voice
  // connection now in use does not have is dropped.
  private async readAloudWithout(id: string | null, choice: AiDefaults['readAloud'] | undefined) {
    if (choice?.kind === 'connection' && choice.connectionId === id) return { kind: 'automatic' as const };
    if (choice?.kind !== 'automatic' || !choice.voice) return choice;
    const speaker = (await this.list()).find((item) => item.speech);
    return speaker?.provider === choice.voice.provider ? choice : { kind: 'automatic' as const };
  }

  // Checks the new key first, so a key that does not work leaves the connection as it was.
  async replaceKey(id: string, apiKey: string): Promise<Connection> {
    if (!apiKey) throw new BadRequestException('ai.enterKey');
    const { row, credential, save } = await this.credential(id);
    if (PROVIDERS.find((item) => item.id === row.provider)?.kind !== 'api_key')
      throw new BadRequestException('ai.noKey');
    const next: Credential = { ...credential(), apiKey };
    try {
      await listModels(next, 'chat');
    } catch (error) {
      throw new BadRequestException(aiErrorSaid(error));
    }
    await save(next);
    return this.refresh(id);
  }

  async refresh(id: string): Promise<Connection> {
    const { row, credential, save } = await this.credential(id);
    try {
      const models = await listModels(credential(), 'chat', { onCredentialChange: save });
      const embeddingModels = await listModels(credential(), 'embedding', { onCredentialChange: save }).catch(() => []);
      const transcriptionModels = await listModels(credential(), 'transcription', { onCredentialChange: save }).catch(
        () => [],
      );
      const imageModels = await listModels(credential(), 'image', { onCredentialChange: save }).catch(() => []);
      const videoModels = await listModels(credential(), 'video', { onCredentialChange: save }).catch(() => []);
      this.voices.delete(row.id);
      for (const key of this.windowAsked.keys()) if (key.startsWith(`${row.id}:`)) this.windowAsked.delete(key);
      // What was learned about pictures is asked again: the list may say otherwise now. So is the size on the person's
      // own server, which they may have changed.
      const own = row.provider === 'openai-compatible';
      const limits = Object.fromEntries(
        Object.entries(row.limits as Limits).map(
          ([
            model,
            { noImages: _, noToolImages: __, noPdf: ___, noToolPdf: ____, learned, loaded: _____, ...rest },
          ]) => [model, { ...rest, ...(!own && learned !== undefined && { learned }) }],
        ),
      );
      const [updated] = await this.db
        .update(aiConnections)
        .set({
          models,
          // A model that the provider no longer lists is forgotten here too.
          disabledModels: sql`(select coalesce(jsonb_agg(off.model), '[]'::jsonb) from jsonb_array_elements(${aiConnections.disabledModels}) as off(model) where ${JSON.stringify(models.map((model) => model.id))}::jsonb @> off.model)`,
          embeddingModels,
          transcriptionModels,
          imageModels,
          videoModels,
          limits,
        })
        .where(eq(aiConnections.id, row.id))
        .returning();
      return this.view(updated ?? row);
    } catch (error) {
      throw new BadRequestException(aiErrorSaid(error));
    }
  }

  async test(ref: ModelRef): Promise<ModelTestResult> {
    await this.requireModel(ref, 'models');
    const { credential, save } = await this.credential(ref.connectionId);
    const result = await testModel(credential(), ref.model, {
      onCredentialChange: save,
      reasoningEffort: ref.effort ?? undefined,
    });
    if (result.ok) await this.askWindow(ref);
    return result;
  }

  async testEmbedding(ref: ModelRef) {
    const { credential, save } = await this.credential(ref.connectionId);
    return testEmbedding(credential(), ref.model, { onCredentialChange: save });
  }

  async defaults(): Promise<AiDefaultsView> {
    const value = (await this.settings.get()).aiDefaults as Partial<AiDefaults>;
    return {
      defaults: value.assistantModel
        ? {
            assistantModel: value.assistantModel,
            backgroundModel: value.backgroundModel ?? null,
            judgeModel: value.judgeModel ?? null,
            dictation: value.dictation ?? { kind: 'device' },
            readAloud: value.readAloud ?? { kind: 'automatic' },
            pictures: value.pictures ?? { kind: 'automatic' },
            videos: value.videos ?? { kind: 'automatic' },
          }
        : null,
      recommendedJudge: await this.recommendedJudge(),
    };
  }

  // The first trusted model, in the list's order, that a connection of the server offers.
  async recommendedJudge(): Promise<ModelRef | null> {
    const connections = await this.list();
    for (const key of TRUSTED_JUDGE_MODELS)
      for (const connection of connections) {
        const model = connection.models.find((item) => modelKey(item.id) === key);
        if (model) return { connectionId: connection.id, model: model.id };
      }
    return null;
  }

  // The model that checks actions for Auto: the admin's choice while a connection offers it, else, with none chosen, the
  // recommended one. Null: there is none, and Auto asks as Ask does.
  async judge(): Promise<ModelRef | null> {
    const { judgeModel } = (await this.settings.get()).aiDefaults as Partial<AiDefaults>;
    if (!judgeModel) return this.recommendedJudge();
    return (await this.offersModel(judgeModel)) ? judgeModel : null;
  }

  // The approval mode in use for a person: the one they chose, or with none Auto while there is a model for its check,
  // and Ask when there is none.
  async approvalMode(chosen: ApprovalMode | null | undefined): Promise<ApprovalMode> {
    return chosen ?? ((await this.judge()) ? 'auto' : 'ask');
  }

  async saveDefaults(input: AiDefaults): Promise<void> {
    await this.requireModel(input.assistantModel, 'models');
    if (input.backgroundModel) await this.requireModel(input.backgroundModel, 'models');
    if (input.judgeModel) await this.requireModel(input.judgeModel, 'models');
    if (input.dictation.kind === 'model') await this.requireModel(input.dictation.model, 'transcriptionModels');
    if (input.pictures.kind === 'model') await this.requireModel(input.pictures.model, 'imageModels');
    if (input.videos.kind === 'model') await this.requireModel(input.videos.model, 'videoModels');
    const { readAloud } = input;
    if (readAloud.kind === 'connection' || readAloud.kind === 'automatic') {
      const speakers = (await this.list()).filter((item) => item.speech);
      const connection =
        readAloud.kind === 'connection' ? speakers.find((item) => item.id === readAloud.connectionId) : speakers[0];
      if (readAloud.kind === 'connection' && !connection) throw new BadRequestException('ai.connectionSilent');
      // A default voice is one of the voice connection's own; any voice of the device is taken as it is.
      if (readAloud.voice && !(connection && (await this.offers(connection, readAloud.voice))))
        throw new BadRequestException(NOT_OFFERED);
    }
    await this.settings.update({ aiDefaults: input });
    await this.setup.mark('ai', 'done');
  }

  // The model that makes pictures: the admin's choice while its connection offers it; for Automatic, of the first
  // connection that has image models, the one Yana prefers. Null: Off, or there is none.
  async pictureModel(): Promise<ModelRef | null> {
    const choice = ((await this.settings.get()).aiDefaults as Partial<AiDefaults>).pictures ?? { kind: 'automatic' };
    if (choice.kind === 'off') return null;
    const connections = await this.list();
    if (choice.kind === 'model') {
      const { connectionId, model } = choice.model;
      const offered = connections.find((item) => item.id === connectionId)?.imageModels.some(({ id }) => id === model);
      return offered ? choice.model : null;
    }
    const connection = connections.find((item) => item.imageModels.length > 0);
    if (!connection) return null;
    const known = PICTURE_MODELS.map((key) => connection.imageModels.find((item) => modelKey(item.id) === key));
    const model = known.find(Boolean) ?? connection.imageModels[0];
    return model ? { connectionId: connection.id, model: model.id } : null;
  }

  // Makes a picture with that model, and records what it took. Throws an AiError when the provider fails or refuses.
  async makePicture(
    request: {
      prompt: string;
      shape?: PictureShape;
      transparent?: boolean;
      images?: { bytes: Uint8Array; type: string }[];
    },
    signal: AbortSignal,
    meta: UsageMeta,
  ): Promise<MadePicture> {
    const ref = await this.pictureModel();
    if (!ref) throw new AiError('unsupported', 'Making pictures is off, or no connection can make them now.');
    const { row, credential, save } = await this.credential(ref.connectionId);
    const made = await makePicture(credential(), ref.model, request, { onCredentialChange: save, signal });
    await this.record(ref, row.provider, meta, 0, made.usage, undefined, made.usd, made.sourceTokens);
    return made;
  }

  // The model that makes videos: as for pictures, but Automatic takes only a model that Yana knows, never just any of a
  // connection's, whose prices differ by more than ten times.
  async videoModel(): Promise<ModelRef | null> {
    const choice = ((await this.settings.get()).aiDefaults as Partial<AiDefaults>).videos ?? { kind: 'automatic' };
    if (choice.kind === 'off') return null;
    const connections = await this.list();
    if (choice.kind === 'model') {
      const { connectionId, model } = choice.model;
      const offered = connections.find((item) => item.id === connectionId)?.videoModels.some(({ id }) => id === model);
      return offered ? choice.model : null;
    }
    for (const connection of connections)
      for (const key of VIDEO_MODELS) {
        const model = connection.videoModels.find((item) => modelKey(item.id) === key);
        if (model) return { connectionId: connection.id, model: model.id };
      }
    return null;
  }

  // Starts a video with `ref` and gives the provider's id of it. These throw an AiError when the provider fails or
  // refuses, and a NotFoundException once the connection is gone.
  async startVideo(ref: ModelRef, request: VideoRequest, signal: AbortSignal): Promise<string> {
    const { credential } = await this.credential(ref.connectionId);
    return startVideo(credential(), ref.model, request, { signal });
  }

  async videoState(ref: ModelRef, job: string, signal: AbortSignal): Promise<VideoState> {
    const { credential } = await this.credential(ref.connectionId);
    return videoState(credential(), job, { signal });
  }

  async video(ref: ModelRef, url: string, signal: AbortSignal): Promise<Buffer> {
    const { credential } = await this.credential(ref.connectionId);
    return fetchVideo(credential(), url, { signal });
  }

  async leaveVideo(ref: ModelRef, job: string, stop: boolean): Promise<void> {
    const { credential } = await this.credential(ref.connectionId);
    await leaveVideo(credential(), job, stop);
  }

  // Records what a finished video took, for the reply that started it.
  async recordVideo(
    ref: ModelRef,
    job: { userId: string; assistantId: string; replyId: string; attempt: number },
    done: Extract<VideoState, { state: 'done' }>,
  ): Promise<void> {
    const { row } = await this.credential(ref.connectionId);
    const [reply] = await this.db
      .select({ chatId: messages.chatId })
      .from(messages)
      .where(eq(messages.id, job.replyId));
    const { userId, assistantId, replyId: messageId, attempt } = job;
    const meta = { kind: 'video' as const, userId, assistantId, chatId: reply?.chatId, messageId, attempt };
    await this.record(ref, row.provider, meta, 0, done.usage, undefined, done.usd);
  }

  // Whether one of `connections` (from `list()`) offers the chat model, with its effort level when one is chosen.
  offeredIn(connections: Connection[], ref: ModelRef): boolean {
    const model = connections
      .find((item) => item.id === ref.connectionId)
      ?.models.find((item) => item.id === ref.model);
    return !!model && (!ref.effort || model.efforts.includes(ref.effort));
  }

  async offersModel(ref: ModelRef): Promise<boolean> {
    return this.offeredIn(await this.list(), ref);
  }

  // Checks that a connection offers the model, and the effort level when one is chosen.
  async requireModel(ref: ModelRef, list: ModelList, connections?: Connection[]): Promise<void> {
    const connection = (connections ?? (await this.list())).find((item) => item.id === ref.connectionId);
    const model = connection?.[list].find((item) => item.id === ref.model);
    if (!model) throw new BadRequestException('ai.modelNotAvailable');
    if (ref.effort && !model.efforts.includes(ref.effort)) throw new BadRequestException('ai.effortNotOffered');
  }

  // A short sample of reading aloud, through a chosen connection or the first one that can, with `voice` (an id of
  // that connection's voices) or its standard voice.
  async voiceSample(
    connectionId: string | null,
    voice: string | null | undefined,
    userId: string,
  ): Promise<{ audio: Uint8Array; mimeType: string }> {
    const connections = (await this.list()).filter((item) => item.speech);
    const connection = connectionId ? connections.find((item) => item.id === connectionId) : connections[0];
    if (!connection) throw new BadRequestException('ai.noneReadsAloud');
    return this.speakWith(connection, SAMPLE, voice ?? undefined, userId);
  }

  // The voices of a connection that can speak, kept for an hour.
  async voicesOf(connectionId: string): Promise<Voice[]> {
    const kept = this.voices.get(connectionId);
    if (kept && Date.now() - kept.at < VOICES_KEPT_MS) return kept.voices;
    const { row, credential, save } = await this.credential(connectionId);
    if (!SPEECH_PROVIDERS.includes(row.provider)) throw new BadRequestException('ai.connectionSilent');
    try {
      const voices = await listVoices(credential(), { onCredentialChange: save });
      this.voices.set(connectionId, { voices, at: Date.now() });
      return voices;
    } catch (error) {
      throw new BadRequestException(aiErrorSaid(error));
    }
  }

  // Whether `voice` is one of the connection's voices.
  private async offers(connection: Connection, voice: VoiceChoice): Promise<boolean> {
    if (voice.provider !== connection.provider) return false;
    return (await this.voicesOf(connection.id)).some((item) => item.id === voice.id);
  }

  // How replies are read aloud, and the connection that reads them: null when Read aloud is off or on the device.
  // Automatic is the device while no connection can speak.
  private async speaking(): Promise<{ view: ReadAloudView; connection: Connection | null }> {
    const choice = ((await this.settings.get()).aiDefaults as Partial<AiDefaults>).readAloud ?? { kind: 'automatic' };
    const off = { view: { mode: 'off' as const, provider: null, voice: null }, connection: null };
    if (choice.kind === 'off') return off;
    const device = (voice: VoiceChoice | null) => ({
      view: { mode: 'device' as const, provider: null, voice },
      connection: null,
    });
    if (choice.kind === 'device') return device(choice.voice ?? null);
    const speakers = (await this.list()).filter((item) => item.speech);
    const connection =
      (choice.kind === 'connection' ? speakers.find((item) => item.id === choice.connectionId) : speakers[0]) ?? null;
    if (!connection) return choice.kind === 'automatic' ? device(null) : off;
    // A default voice of another provider, from before the connection changed, is not used.
    const voice = choice.voice?.provider === connection.provider ? choice.voice : null;
    return { view: { mode: 'server', provider: connection.provider, voice }, connection };
  }

  async readAloudView(): Promise<ReadAloudView> {
    return (await this.speaking()).view;
  }

  // The voices a person can choose for an assistant: the voice connection's, none when the server does not speak.
  async voiceList(): Promise<ReadAloudView & { voices: Voice[] }> {
    const { view, connection } = await this.speaking();
    return { ...view, voices: connection ? await this.voicesOf(connection.id) : [] };
  }

  // Checks a voice chosen for an assistant: any voice of the device, else one of the voice connection's.
  async requireVoice(voice: VoiceChoice): Promise<void> {
    if (voice.provider === 'device') return;
    const { connection } = await this.speaking();
    if (!(connection && (await this.offers(connection, voice)))) throw new BadRequestException(NOT_OFFERED);
  }

  // A person's sample of a voice, or of the default voice when `voice` is null, through the voice connection.
  async personSample(voice: VoiceChoice | null, userId: string): Promise<{ audio: Uint8Array; mimeType: string }> {
    const { view, connection } = await this.speaking();
    if (!connection) throw new BadRequestException('ai.noServerVoices');
    if (voice && !(await this.offers(connection, voice))) throw new BadRequestException(NOT_OFFERED);
    return this.speakWith(connection, SAMPLE, (voice ?? view.voice)?.id, userId);
  }

  // The model that turns speech into text: the admin's choice while its connection offers it. Null: the phone's own.
  private async dictationModel(): Promise<{ ref: ModelRef; name: string; connection: Connection } | null> {
    const choice = ((await this.settings.get()).aiDefaults as Partial<AiDefaults>).dictation;
    if (choice?.kind !== 'model') return null;
    const { connectionId, model: id } = choice.model;
    const connection = (await this.list()).find((item) => item.id === connectionId);
    const model = connection?.transcriptionModels.find((item) => item.id === id);
    return connection && model ? { ref: choice.model, name: model.name, connection } : null;
  }

  // The outside companies that get what people write on this server: every connection's that is on, as Automatic can use any of
  // them. An AI on this machine or the home network is the server's own; another address is named by its host.
  async outsideCompanies(): Promise<string[]> {
    const rows = await this.db
      .select({ provider: aiConnections.provider, baseUrl: aiConnections.baseUrl })
      .from(aiConnections)
      .where(eq(aiConnections.enabled, true));
    const names = rows.flatMap(({ provider, baseUrl }) => {
      if (provider !== 'openai-compatible') return [companyOf(provider)];
      const host = URL.parse(baseUrl ?? '')?.hostname ?? '';
      return !host || isLocalSite(baseUrl ?? '') || isThisMachine(host) ? [] : [host];
    });
    return [...new Set(names)].sort();
  }

  // Its name, for the people who dictate.
  async dictationName(): Promise<string | null> {
    return (await this.dictationModel())?.name ?? null;
  }

  // The same model for the voice notes of plugins: `destination` is the company or the server that gets the audio.
  async speechModel(): Promise<SpeechModel | null> {
    const model = await this.dictationModel();
    if (!model) return null;
    const { provider, baseUrl, label } = model.connection;
    return {
      id: `${model.ref.connectionId}:${model.ref.model}`,
      name: model.name,
      destination: provider === 'openai-compatible' ? (URL.parse(baseUrl ?? '')?.host ?? label) : companyOf(provider),
    };
  }

  // The words of a recording (M4A), through that model. Of a person's: its length is counted. Of a plugin's, which
  // counts its own minutes: only through the model `id`.
  async dictate(
    audio: Uint8Array<ArrayBuffer>,
    by: { userId: string } | { id: string; signal: AbortSignal },
  ): Promise<string> {
    const only = 'id' in by ? by : null;
    const model = await this.dictationModel();
    if (!model || (only && only.id !== `${model.ref.connectionId}:${model.ref.model}`))
      throw new BadRequestException('ai.noDictation');
    const { credential, save } = await this.credential(model.ref.connectionId);
    try {
      const text = await transcribe(credential(), model.ref.model, audio, {
        onCredentialChange: save,
        ...(only && { signal: only.signal }),
      });
      if ('userId' in by)
        await this.recordVoice({
          kind: 'dictation',
          userId: by.userId,
          provider: model.connection.provider,
          model: model.ref.model,
          amount: m4aDuration(audio),
        });
      return text;
    } catch (error) {
      if (only) throw error;
      throw new BadRequestException(aiErrorSaid(error));
    }
  }

  // Counts voice that a provider handled. What cannot be counted is logged, and the person still gets the result.
  private async recordVoice(
    row: Omit<typeof voiceUsage.$inferInsert, 'amount'> & { amount: number | null },
  ): Promise<void> {
    const { amount } = row;
    if (amount === null) return this.logger.warn('A dictation was not counted: its length could not be read');
    try {
      await this.db.insert(voiceUsage).values({ ...row, amount });
    } catch (error) {
      this.logger.warn(`Voice use was not recorded: ${noteError('ai', error)}`);
    }
  }

  private async speakWith(connection: Connection, text: string, voice: string | undefined, userId: string) {
    const { credential, save } = await this.credential(connection.id);
    try {
      const spoken = await speak(credential(), text, { onCredentialChange: save, voice });
      await this.recordVoice({
        kind: 'read-aloud',
        userId,
        provider: connection.provider,
        model: speechModelOf(connection.provider, voice),
        amount: text.length,
      });
      return spoken;
    } catch (error) {
      throw new BadRequestException(aiErrorSaid(error));
    }
  }

  // One piece of a text read aloud, and how many pieces it has: the text is cut after sentences. Groq's and Mistral's voices read bracketed words as directions, so brackets are left out for them.
  // A piece read in the last day is given again from the speech cache of `messageId`, with no call to the voice. The
  // voice: the assistant's own while the voice connection has it, else the default voice, else the standard one.
  async readAloud(
    messageId: string,
    // Null for a reply in a group whose assistant was deleted.
    assistantId: string | null,
    text: string,
    piece: number,
    userId: string,
  ): Promise<{ audio: Uint8Array; mimeType: string; pieces: number }> {
    const { view, connection } = await this.speaking();
    if (view.mode === 'device') throw new BadRequestException('ai.deviceReads');
    if (!connection) throw new BadRequestException('ai.readAloudOff');
    const [assistant] = assistantId
      ? await this.db.select({ voice: assistants.voice }).from(assistants).where(eq(assistants.id, assistantId))
      : [];
    const own = assistant?.voice as VoiceChoice | null | undefined;
    const voice = (own?.provider === connection.provider ? own : view.voice)?.id ?? '';
    const plain = ['groq', 'mistral'].includes(connection.provider) ? text.replace(/[[\]]/g, '') : text;
    const pieces = speechPieces(plain, connection.provider === 'groq' ? 200 : SPEECH_PIECE, SPEECH_FIRST);
    const part = pieces[piece];
    if (!part) throw new BadRequestException('ai.nothingToRead');
    const key = createHash('sha256').update(`${connection.id}\n${voice}\n${part}`).digest('hex');
    const [cached] = await this.db
      .select({ audio: speechCache.audio, mimeType: speechCache.mimeType })
      .from(speechCache)
      .where(
        and(
          eq(speechCache.messageId, messageId),
          eq(speechCache.piece, piece),
          eq(speechCache.key, key),
          gt(speechCache.createdAt, SPEECH_KEPT_SINCE),
        ),
      );
    if (cached) return { audio: new Uint8Array(cached.audio), mimeType: cached.mimeType, pieces: pieces.length };
    const spoken = await this.speakWith(connection, part, voice || undefined, userId);
    const row = { key, mimeType: spoken.mimeType, audio: Buffer.from(spoken.audio), createdAt: sql`now()` };
    await this.db
      .insert(speechCache)
      .values({ messageId, piece, ...row })
      .onConflictDoUpdate({ target: [speechCache.messageId, speechCache.piece], set: row });
    await this.db.delete(speechCache).where(lt(speechCache.createdAt, SPEECH_KEPT_SINCE));
    return { ...spoken, pieces: pieces.length };
  }

  // ChatGPT: the person signs in at OpenAI, then pastes back the address the browser ended on.
  async startChatGpt() {
    this.sweep();
    const settings = await this.settings.get();
    let hostId = await this.settings.secret(HOST_ID);
    if (!hostId) {
      hostId = randomUUID();
      await this.settings.setSecret(HOST_ID, hostId);
    }
    const { attempt, authorizeUrl } = startChatGptSignIn({ hostId, appName: settings.name });
    const attemptId = randomUUID();
    this.chatgpt.set(attemptId, { attempt, expiresAt: Date.now() + ATTEMPT_LIFETIME_MS });
    return { attemptId, authorizeUrl, redirectUri: attempt.redirectUri };
  }

  async finishChatGpt(attemptId: string, pastedUrl: string): Promise<Connection> {
    const pending = this.chatgpt.get(attemptId);
    if (!pending) throw new BadRequestException('ai.signInExpired');
    let credential: Credential;
    try {
      credential = await finishChatGptSignIn(pending.attempt, pastedUrl);
    } catch (error) {
      throw new BadRequestException(aiErrorSaid(error));
    }
    this.chatgpt.delete(attemptId);
    return this.save(credential, 'ChatGPT', null);
  }

  // GitHub Copilot: the person enters a code at GitHub while the server polls.
  async startCopilot() {
    this.sweep();
    try {
      const { attempt, userCode, verificationUri, expiresAt } = await startCopilotSignIn();
      const attemptId = randomUUID();
      this.copilot.set(attemptId, { attempt, expiresAt: Date.parse(expiresAt) });
      return { attemptId, userCode, verificationUri, expiresAt };
    } catch (error) {
      throw new BadRequestException(aiErrorSaid(error));
    }
  }

  async pollCopilot(attemptId: string): Promise<CopilotPoll> {
    const pending = this.copilot.get(attemptId);
    if (!pending) return { status: 'failed', message: 'This sign-in has expired. Start again.' };
    const result = await pollCopilotSignIn(pending.attempt).catch((error: unknown) => ({
      status: 'failed' as const,
      ...aiErrorSaid(error),
    }));
    if (result.status === 'pending') {
      pending.attempt = { ...pending.attempt, intervalMs: result.intervalMs };
      return result;
    }
    this.copilot.delete(attemptId);
    if (result.status === 'failed') return result;
    try {
      return { status: 'approved', connection: await this.save(result.credential, 'GitHub Copilot', null) };
    } catch (error) {
      return { status: 'failed', message: error instanceof Error ? error.message : 'The connection was not saved.' };
    }
  }

  // A text reply from the default assistant model, for writing help. Null when no default model is saved.
  async replyWithDefault(
    request: { system: string; prompt: string; maxOutputTokens?: number },
    meta: UsageMeta,
  ): Promise<string | null> {
    const defaults = (await this.settings.get()).aiDefaults as Partial<AiDefaults>;
    const ref = defaults.assistantModel;
    if (!ref) return null;
    try {
      return (await this.generate(ref, request, meta)).text;
    } catch (error) {
      throw new BadRequestException(aiErrorSaid(error));
    }
  }

  // The lowest effort level a model takes, or undefined when it takes none.
  async lowestEffort(ref: ModelRef): Promise<ModelRef['effort'] | undefined> {
    const connection = (await this.list()).find((item) => item.id === ref.connectionId);
    return connection?.models.find((item) => item.id === ref.model)?.efforts[0];
  }

  // A model's name as its connection lists it.
  async modelName(ref: ModelRef): Promise<string> {
    const connection = (await this.list()).find((item) => item.id === ref.connectionId);
    return connection?.models.find((item) => item.id === ref.model)?.name ?? ref.model;
  }

  // A chosen chat model, or null when its connection no longer offers it.
  async chosenModel(ref: ModelRef): Promise<ModelRef | null> {
    return (await this.listed(ref)) ? ref : null;
  }

  private async listed(ref: ModelRef): Promise<ListedModel | undefined> {
    const [row] = await this.db
      .select({ models: aiConnections.models, disabledModels: aiConnections.disabledModels })
      .from(aiConnections)
      .where(and(eq(aiConnections.id, ref.connectionId), eq(aiConnections.enabled, true)));
    if (!row || isOff(row, ref.model)) return undefined;
    return (row.models as ListedModel[]).find((item) => item.id === ref.model);
  }

  // An assistant's models. Its reply model: its own while a connection offers it, else the server's assistant model.
  // Its background model: its own while offered, else the server's background model, else its reply model.
  async assistantModels(assistantId: string): Promise<{ reply: ModelRef | null; background: ModelRef | null }> {
    const [row] = await this.db
      .select({ model: assistants.model, backgroundModel: assistants.backgroundModel })
      .from(assistants)
      .where(eq(assistants.id, assistantId));
    const defaults = (await this.settings.get()).aiDefaults as Partial<AiDefaults>;
    const own = async (ref: unknown) => (ref ? this.chosenModel(ref as ModelRef) : null);
    const reply = (await own(row?.model)) ?? defaults.assistantModel ?? null;
    const background = (await own(row?.backgroundModel)) ?? defaults.backgroundModel ?? reply;
    return { reply, background };
  }

  // The context window Yana counts for a model: a smaller limit learned from the provider, a size the admin entered,
  // the size in the connection's model list, what the person's own server says of a loaded model, the catalog's (never
  // for that server), else UNKNOWN_WINDOW.
  async windowOf(ref: ModelRef): Promise<ModelWindow> {
    const [row] = await this.db
      .select({ provider: aiConnections.provider, models: aiConnections.models, limits: aiConnections.limits })
      .from(aiConnections)
      .where(eq(aiConnections.id, ref.connectionId));
    const listed = (row?.models as ListedModel[] | undefined)?.find((item) => item.id === ref.model);
    const own = row?.provider === 'openai-compatible';
    const entry = row && !own ? this.catalog.current()?.lookup(row.provider, ref.model) : undefined;
    const limits = (row?.limits as Limits | undefined)?.[ref.model] ?? {};
    const known = (own ? ownWindow(listed, limits) : listed?.contextWindow) ?? entry?.contextWindow ?? UNKNOWN_WINDOW;
    return {
      window: limits.learned !== undefined ? Math.min(limits.learned, known) : known,
      maxOutput: entry?.maxOutputTokens ?? null,
    };
  }

  // The multiplier that a chat or a task without a count of its own starts with on a model: that of the model's newest
  // first call anywhere, never above UNCALIBRATED.
  async multiplierOn(ref: ModelRef, db: Pick<Db, 'select'> = this.db): Promise<number> {
    return Math.min(UNCALIBRATED, multiplierOf(await this.countOf(ref, db)));
  }

  // The provider's count of a model's newest first call, with Yana's estimate of it: of a chat's replies, or of any
  // chat, ask or routine in the last 30 days (the table keeps every call).
  async countOf(ref: ModelRef, db: Pick<Db, 'select'> = this.db, chatId?: string) {
    const [row] = await db
      .select({ estimate: aiUsage.estimate, input: aiUsage.input, images: aiUsage.images })
      .from(aiUsage)
      .where(
        and(
          chatId ? eq(aiUsage.chatId, chatId) : gt(aiUsage.createdAt, sql`now() - interval '30 days'`),
          eq(aiUsage.connectionId, ref.connectionId),
          eq(aiUsage.model, ref.model),
          inArray(aiUsage.kind, chatId ? ['reply'] : ['reply', 'ask', 'routine']),
          eq(aiUsage.step, 0),
          isNotNull(aiUsage.estimate),
          isNotNull(aiUsage.input),
        ),
      )
      .orderBy(desc(aiUsage.createdAt))
      .limit(1);
    // The pictures of that call are taken out of the provider's count: the multiplier is the text's alone.
    return row && { estimate: row.estimate, input: row.input === null ? null : row.input - (row.images ?? 0) };
  }

  // Whether a model sees a picture in the person's message: not after the provider refused one for it, not on the
  // person's own server (for now), else as the connection's own list says, else as the catalog says; a model that
  // neither describes sees on a vendor's own route (a refusal is learned), and not elsewhere.
  async seesImages(ref: ModelRef): Promise<boolean> {
    const [row] = await this.db
      .select({ provider: aiConnections.provider, models: aiConnections.models, limits: aiConnections.limits })
      .from(aiConnections)
      .where(eq(aiConnections.id, ref.connectionId));
    return row ? this.sees(row, ref.model) : false;
  }

  private sees(row: Pick<Row, 'provider' | 'models' | 'limits'>, model: string): boolean {
    if ((row.limits as Limits)[model]?.noImages || row.provider === 'openai-compatible') return false;
    const listed = (row.models as ListedModel[]).find((item) => item.id === model);
    if (typeof listed?.vision === 'boolean') return listed.vision;
    return this.catalog.current()?.lookup(row.provider, model)?.supportsVision ?? vendorRoute(row.provider);
  }

  // Whether a model's route sends a picture inside a tool's result, as file_read gives one.
  // Whether a model's route takes a PDF as itself: in the person's message (`message`), or in a tool's result (`tool`);
  // not after the provider refused one there for it.
  async takesPdf(ref: ModelRef): Promise<{ message: boolean; tool: boolean }> {
    const [row] = await this.db
      .select({ provider: aiConnections.provider, limits: aiConnections.limits })
      .from(aiConnections)
      .where(eq(aiConnections.id, ref.connectionId));
    const route = row ? takesPdf(row.provider, ref.model) : false;
    const learned = row ? ((row.limits as Limits)[ref.model] ?? {}) : {};
    return { message: route && !learned.noPdf, tool: route && !learned.noToolPdf };
  }

  // Not after the provider refused one there for it.
  async toolImages(ref: ModelRef): Promise<boolean> {
    const [row] = await this.db
      .select({ provider: aiConnections.provider, limits: aiConnections.limits })
      .from(aiConnections)
      .where(eq(aiConnections.id, ref.connectionId));
    return row ? !(row.limits as Limits)[ref.model]?.noToolImages && takesToolImages(row.provider, ref.model) : false;
  }

  // Whether a chat model of the server other than `ref` sees pictures.
  async otherSeesImages(ref: ModelRef | null): Promise<boolean> {
    const rows = await this.db.select().from(aiConnections).where(eq(aiConnections.enabled, true));
    return rows.some((row) =>
      (row.models as ListedModel[]).some(
        (model) =>
          !(row.id === ref?.connectionId && model.id === ref.model) &&
          !isOff(row, model.id) &&
          this.sees(row, model.id),
      ),
    );
  }

  // The provider refused a picture, saying the model takes none (`noImages`: its replies get references instead) or
  // none in a tool's result (`noToolImages`: file_read answers in words).
  async learnNoImages(
    ref: ModelRef,
    which: 'noImages' | 'noToolImages' | 'noPdf' | 'noToolPdf' = 'noImages',
  ): Promise<void> {
    const model = ref.model;
    await this.db
      .update(aiConnections)
      .set({
        limits: sql`${aiConnections.limits} || jsonb_build_object(${model}::text, coalesce(${aiConnections.limits} -> ${model}::text, '{}'::jsonb) || jsonb_build_object(${which}::text, true))`,
      })
      .where(eq(aiConnections.id, ref.connectionId));
  }

  // Turns a whole connection on or off for everyone. One that the server's own choices use stays on. What already runs
  // on it, such as a reply or a video, ends as it would.
  async switchConnection(id: string, enabled: boolean): Promise<Connection> {
    if (!enabled && (await this.connectionUsedByServer(id))) throw new BadRequestException('ai.connectionInUse');
    const [updated] = await this.db.update(aiConnections).set({ enabled }).where(eq(aiConnections.id, id)).returning();
    if (!updated) throw new NotFoundException('ai.connectionGone');
    // Automatic may read aloud with this one from now on, which does not have another provider's default voice.
    const defaults = (await this.settings.get()).aiDefaults as Partial<AiDefaults>;
    if (enabled && defaults.readAloud?.kind === 'automatic' && defaults.readAloud.voice)
      await this.settings.update({
        aiDefaults: { ...defaults, readAloud: await this.readAloudWithout(null, defaults.readAloud) },
      });
    return this.view(updated);
  }

  // Whether the admin chose anything of a connection: a model of any kind, or the voice that reads aloud. Automatic
  // choices move on by themselves, except the one with a default voice, which only the connection now in use has.
  private async connectionUsedByServer(id: string): Promise<boolean> {
    const settings = await this.settings.get();
    const defaults = settings.aiDefaults as Partial<AiDefaults>;
    const memory = settings.memory as MemorySettings | null;
    const { dictation, readAloud, pictures, videos } = defaults;
    const models = [
      defaults.assistantModel,
      defaults.backgroundModel,
      defaults.judgeModel,
      ...[dictation, pictures, videos].map((choice) => (choice?.kind === 'model' ? choice.model : null)),
      ...(memory?.mode === 'advanced' ? [memory.memoryModel, memory.embeddingModel] : []),
    ];
    if (models.some((ref) => ref?.connectionId === id)) return true;
    if (readAloud?.kind === 'connection') return readAloud.connectionId === id;
    if (readAloud?.kind !== 'automatic' || !readAloud.voice) return false;
    return (await this.list()).find((item) => item.speech)?.id === id;
  }

  // Turns a chat model on or off for everyone. One that the server's own choices use stays on.
  async switchModel(id: string, input: { model: string; enabled: boolean }): Promise<Connection> {
    const { row } = await this.credential(id);
    const { model, enabled } = input;
    if (!(row.models as ListedModel[]).some((item) => item.id === model))
      throw new BadRequestException('ai.noSuchModel');
    if (!enabled && (await this.usedByServer({ connectionId: id, model })))
      throw new BadRequestException('ai.modelInUse');
    const others = sql`${aiConnections.disabledModels} - ${model}::text`;
    const [updated] = await this.db
      .update(aiConnections)
      .set({ disabledModels: enabled ? others : sql`(${others}) || jsonb_build_array(${model}::text)` })
      .where(eq(aiConnections.id, id))
      .returning();
    if (!updated) throw new NotFoundException('ai.connectionGone');
    return this.view(updated);
  }

  // Whether the admin chose a chat model for the assistants, background work, the safety check or memory.
  private async usedByServer(ref: ModelRef): Promise<boolean> {
    const settings = await this.settings.get();
    const defaults = settings.aiDefaults as Partial<AiDefaults>;
    const memory = settings.memory as MemorySettings | null;
    return [
      defaults.assistantModel,
      defaults.backgroundModel,
      defaults.judgeModel,
      memory?.mode === 'advanced' ? memory.memoryModel : null,
    ].some((used) => used?.connectionId === ref.connectionId && used.model === ref.model);
  }

  // A model's context window as the admin entered it, on a connection to their own server only.
  async enterWindow(id: string, input: { model: string; tokens: number | null }): Promise<Connection> {
    const { row } = await this.credential(id);
    if (row.provider !== 'openai-compatible') throw new BadRequestException('ai.windowOwnServer');
    if (!(row.models as ListedModel[]).some((model) => model.id === input.model))
      throw new BadRequestException('ai.noSuchModel');
    // Only this model's entry, and only its entered size: a limit learned meanwhile stays.
    const model = input.model;
    const entry = sql`coalesce(${aiConnections.limits} -> ${model}::text, '{}'::jsonb)`;
    const [updated] = await this.db
      .update(aiConnections)
      .set({
        limits:
          input.tokens === null
            ? sql`${aiConnections.limits} || jsonb_build_object(${model}::text, ${entry} - 'entered')`
            : sql`${aiConnections.limits} || jsonb_build_object(${model}::text, ${entry} || jsonb_build_object('entered', ${input.tokens}::int))`,
      })
      .where(eq(aiConnections.id, id))
      .returning();
    if (!updated) throw new NotFoundException('ai.connectionGone');
    return this.view(updated);
  }

  // The provider's own search for a model, or null when its route has none or refused it since the server started.
  // `again`: also when the route refused it, for a reply that had it before a restart.
  async ownSearchFor(
    ref: ModelRef,
    maxUses: number,
    again = false,
    cacheOnly = false,
  ): Promise<Record<string, unknown> | null> {
    if (!again && this.noOwnSearch.has(`${ref.connectionId}:${ref.model}`)) return null;
    const { credential } = await this.credential(ref.connectionId);
    return ownSearchTools(credential(), ref.model, maxUses, cacheOnly);
  }

  // A route refused the AI's own search: its replies use the engines until the server restarts.
  ownSearchRefused(ref: ModelRef): void {
    this.noOwnSearch.add(`${ref.connectionId}:${ref.model}`);
  }
  private readonly noOwnSearch = new Set<string>();
  // When the person's own server was last asked for a model's window.
  private readonly windowAsked = new Map<string, number>();

  // Keeps a limit that the provider named when it refused a request as too long: the smaller of it and any before.
  async learnLimit(ref: ModelRef, tokens: number): Promise<void> {
    const model = ref.model;
    await this.db
      .update(aiConnections)
      .set({
        limits: sql`${aiConnections.limits} || jsonb_build_object(${model}::text, coalesce(${aiConnections.limits} -> ${model}::text, '{}'::jsonb) || jsonb_build_object('learned', least(coalesce((${aiConnections.limits} -> ${model}::text ->> 'learned')::int, ${tokens}::int), ${tokens}::int)))`,
      })
      .where(eq(aiConnections.id, ref.connectionId));
  }

  // Asks the person's own server what window it gave a model that just answered, so that it is loaded: only when the
  // admin entered none and the server's list says none, and once a minute at most. A new size replaces a learned one.
  async askWindow(ref: ModelRef): Promise<void> {
    const key = `${ref.connectionId}:${ref.model}`;
    if (Date.now() - (this.windowAsked.get(key) ?? 0) < ASK_WINDOW_MS) return;
    this.windowAsked.set(key, Date.now());
    try {
      const { row, credential } = await this.credential(ref.connectionId);
      const limits = (row.limits as Limits)[ref.model];
      const listed = (row.models as ListedModel[]).find((item) => item.id === ref.model);
      if (row.provider !== 'openai-compatible' || limits?.entered || !listed || listed.contextWindow) return;
      const loaded = await serverWindow(credential(), ref.model);
      if (loaded === null || loaded === limits?.loaded) return;
      const model = ref.model;
      await this.db
        .update(aiConnections)
        .set({
          limits: sql`${aiConnections.limits} || jsonb_build_object(${model}::text, (coalesce(${aiConnections.limits} -> ${model}::text, '{}'::jsonb) - 'learned') || jsonb_build_object('loaded', ${loaded}::int))`,
        })
        .where(eq(aiConnections.id, ref.connectionId));
    } catch (error) {
      this.logger.warn(`The size of a model could not be asked: ${noteError('ai', error)}`);
    }
  }

  // The pieces of a model's reply to a conversation, with what each model call took, which is also recorded. It ends
  // early when `signal` aborts, and throws an AiError when the provider fails. `estimate`: Yana's count of what the
  // first call sends.
  async *streamReply(
    ref: ModelRef,
    request: Parameters<typeof streamReply>[2],
    signal: AbortSignal,
    // `session`: what the calls of one piece of work that is no chat and no routine share, so that the provider can
    // keep what they repeat.
    meta: UsageMeta & { estimate?: number; session?: string },
  ): AsyncGenerator<ReplyPart> {
    const { row, credential, save } = await this.credential(ref.connectionId);
    // The provider's count of several calls together is not compared with Yana's estimate of the first.
    const record = (step: number, usage: Usage, wentOn?: true) =>
      this.record(
        ref,
        row.provider,
        step === 0 ? meta : { ...meta, images: undefined },
        step,
        usage,
        step === 0 && !wentOn ? meta.estimate : undefined,
      );
    // Routine usage must survive Stop during a subsequent tool. A recovered provider call has the
    // same workflow and step, so its usage row is counted once.
    // The same for a round of ideas, whose time may run out during a plugin's call.
    const early = Boolean(meta.routineRunId) || meta.kind === 'ideas';
    const input = early ? { ...request, onModelUsage: record } : request;
    for await (const part of streamReply(credential(), ref.model, input, {
      onCredentialChange: save,
      reasoningEffort: ref.effort ?? undefined,
      session: meta.routineRunId ?? meta.chatId ?? meta.session ?? undefined,
      signal,
    })) {
      if (part.type === 'usage' && !early) void record(part.step, part.usage, part.wentOn);
      yield part;
    }
  }

  // A text reply of a chosen model, such as the memory model. Throws an AiError when the provider fails.
  async replyWith(
    ref: ModelRef,
    request: { system: string; prompt: string; maxOutputTokens?: number },
    meta: UsageMeta,
  ): Promise<string> {
    return (await this.generate(ref, request, meta)).text;
  }

  // The same, with whether it ended as the model meant it to.
  async generate(
    ref: ModelRef,
    request: { system: string; prompt: string; maxOutputTokens?: number; timeoutMs?: number; once?: boolean },
    meta: UsageMeta,
  ): Promise<GeneratedReply> {
    const { row, credential, save } = await this.credential(ref.connectionId);
    const reply = await generateReply(credential(), ref.model, request, {
      onCredentialChange: save,
      reasoningEffort: ref.effort ?? undefined,
    });
    void this.record(ref, row.provider, meta, 0, reply.usage);
    return reply;
  }

  // The embeddings of texts with a chosen embedding model. Throws an AiError when the provider fails or is slow.
  async embed(
    ref: ModelRef,
    texts: string[],
    meta: UsageMeta,
    timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<number[][]> {
    const { row, credential, save } = await this.credential(ref.connectionId);
    const { embeddings, tokens } = await embedTexts(credential(), ref.model, texts, {
      onCredentialChange: save,
      timeoutMs,
      signal,
      ...(meta.routineRunId && { maxRetries: 0 }),
    });
    const recorded = this.record(ref, row.provider, meta, 0, {
      input: tokens,
      output: null,
      cacheRead: null,
      cacheWrite: null,
      reasoning: null,
    });
    if (meta.routineRunId) await recorded;
    return embeddings;
  }

  // Records a model call with its price at the catalog's rates; a row that cannot be written is logged and changes
  // nothing else. The space, and the person when the caller does not say, are the assistant's.
  private record(
    ref: ModelRef,
    provider: string,
    meta: UsageMeta,
    step: number,
    usage: Usage | null,
    estimate?: number,
    // The price, when the provider said it.
    usd?: string | null,
    // How much of the input was pictures to change (null: not known).
    pictureInput?: number | null,
  ): Promise<void> {
    // The model just answered, so its own server holds it now and can say its window.
    if (provider === 'openai-compatible') void this.askWindow(ref);
    const at = new Date();
    const cost: UsageCost = usd
      ? { provider, earlier: false, status: 'priced', usd }
      : this.costOf(provider, ref.model, at, meta.kind, usage, pictureInput);
    const assistantId = meta.assistantId ?? null;
    const owner = sql`(select ${assistants.userId} from ${assistants} where ${assistants.id} = ${assistantId})`;
    const space = meta.userId
      ? sql`(select ${assistants.spaceId} from ${assistants} where ${assistants.id} = ${assistantId} and ${assistants.userId} = ${meta.userId})`
      : sql`(select ${assistants.spaceId} from ${assistants} where ${assistants.id} = ${assistantId})`;
    return (
      this.db
        .insert(aiUsage)
        .values({
          createdAt: at,
          kind: meta.kind,
          userId: meta.userId ?? (assistantId ? owner : null),
          assistantId,
          spaceId: assistantId ? space : (meta.spaceId ?? null),
          cost,
          chatId: meta.chatId ?? null,
          messageId: meta.messageId ?? null,
          attempt: meta.attempt ?? null,
          workflowId: meta.workflowId ?? null,
          routineId: meta.routineId,
          routineRunId: meta.routineRunId,
          connectionId: ref.connectionId,
          model: ref.model,
          step,
          estimate: estimate ?? null,
          images: meta.images ?? null,
          input: usage?.input ?? null,
          output: usage?.output ?? null,
          cacheRead: usage?.cacheRead ?? null,
          cacheWrite: usage?.cacheWrite ?? null,
          reasoning: usage?.reasoning ?? null,
        })
        .onConflictDoNothing()
        // A catalog read while the row was written has already priced what waited: this row is priced now.
        .then(() => {
          if (cost.status === 'pending' && this.catalog.current()) void this.catalog.priceWaiting();
        })
        .catch((error) => this.logger.warn(`AI use was not recorded: ${noteError('ai', error)}`))
    );
  }

  // Before the catalog is read, the price waits for it.
  private costOf(
    provider: string,
    model: string,
    at: Date,
    kind: UsageMeta['kind'],
    usage: Usage | null,
    pictureInput?: number | null,
  ): UsageCost {
    try {
      const price = priceUsage(this.catalog.current(), {
        provider,
        model,
        at,
        embedding: kind === 'embed',
        picture: kind === 'image',
        video: kind === 'video',
        pictureInput,
        usage,
      });
      return {
        provider,
        earlier: false,
        // The row does not keep how much of the input was pictures, so such a call cannot be priced later.
        status:
          price.status !== 'no-catalog'
            ? price.status
            : pictureInput === undefined || pictureInput === 0
              ? 'pending'
              : 'no-price',
        usd: price.usd,
      };
    } catch (error) {
      this.logger.warn(`AI use was not priced: ${noteError('ai', error)}`);
      return { provider, earlier: false, status: 'no-price', usd: null };
    }
  }

  // The stored credential, and a way to keep a refreshed one.
  private async credential(id: string) {
    const [row] = await this.db.select().from(aiConnections).where(eq(aiConnections.id, id));
    if (!row) throw new NotFoundException('ai.connectionGone');
    let current = this.box.openJson<Credential>(row.credential);
    const save = async (next: Credential) => {
      current = next;
      await this.db
        .update(aiConnections)
        .set({ credential: this.box.sealJson(next) })
        .where(eq(aiConnections.id, id));
    };
    return { row, credential: () => current, save };
  }

  private sweep() {
    const now = Date.now();
    for (const map of [this.chatgpt, this.copilot] as Map<string, Pending<unknown>>[])
      for (const [id, pending] of map) if (pending.expiresAt < now) map.delete(id);
  }
}
