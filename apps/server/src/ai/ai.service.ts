import { randomUUID } from 'node:crypto';
import {
  type ChatGptAttempt,
  type CopilotAttempt,
  type Credential,
  finishChatGptSignIn,
  listModels,
  PROVIDERS,
  pollCopilotSignIn,
  startChatGptSignIn,
  startCopilotSignIn,
  testEmbedding,
  testModel,
} from '@app/ai';
import type {
  AddConnection,
  AiDefaults,
  Connection,
  CopilotPoll,
  Model,
  ModelRef,
  ModelTestResult,
} from '@app/contracts';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import type { Db } from '../db';
import { aiConnections } from '../db/schema';
import type { SecretBox } from '../secret-box';
import { SettingsStore } from '../settings/settings-store';
import { SetupService } from '../setup/setup.service';
import { DB, SECRET_BOX } from '../tokens';
import { aiErrorMessage } from './errors';

type Row = typeof aiConnections.$inferSelect;
type Pending<T> = { attempt: T; expiresAt: number };

const ATTEMPT_LIFETIME_MS = 20 * 60 * 1000;
// A stable ID for this server, which OpenAI's sign-in asks for.
const HOST_ID = 'chatgpt.hostId';

function view(row: Row): Connection {
  return {
    id: row.id,
    provider: row.provider,
    label: row.label,
    baseUrl: row.baseUrl,
    models: row.models as Model[],
    embeddingModels: row.embeddingModels as Model[],
  };
}

// The server's AI connections. Only the admin adds them, and every user's assistants use them.
@Injectable()
export class AiService {
  private readonly chatgpt = new Map<string, Pending<ChatGptAttempt>>();
  private readonly copilot = new Map<string, Pending<CopilotAttempt>>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(SetupService) private readonly setup: SetupService,
  ) {}

  providers() {
    return PROVIDERS;
  }

  async list(): Promise<Connection[]> {
    const rows = await this.db.select().from(aiConnections).orderBy(asc(aiConnections.createdAt));
    return rows.map(view);
  }

  async add(input: AddConnection): Promise<Connection> {
    const provider = PROVIDERS.find((item) => item.id === input.provider);
    if (!provider || provider.kind === 'subscription') throw new BadRequestException('Choose a provider');
    if (provider.kind === 'api_key' && !input.apiKey) throw new BadRequestException('Enter the API key');
    if (provider.kind === 'server' && !input.baseUrl) throw new BadRequestException('Enter the server address');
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
    let models: Model[];
    try {
      models = await listModels(current, 'chat', { onCredentialChange });
    } catch (error) {
      throw new BadRequestException(aiErrorMessage(error));
    }
    if (models.length === 0) throw new BadRequestException('This connection works, but it offers no chat models.');
    const embeddingModels = await listModels(current, 'embedding', { onCredentialChange }).catch(() => []);
    const [row] = await this.db
      .insert(aiConnections)
      .values({
        provider: current.provider,
        label,
        baseUrl,
        credential: this.box.sealJson(current),
        models,
        embeddingModels,
      })
      .returning();
    if (!row) throw new Error('The connection was not saved');
    return view(row);
  }

  async remove(id: string): Promise<void> {
    await this.db.delete(aiConnections).where(eq(aiConnections.id, id));
    const defaults = (await this.settings.get()).aiDefaults as Partial<AiDefaults>;
    if (defaults.assistantModel?.connectionId === id || defaults.backgroundModel?.connectionId === id) {
      await this.settings.update({ aiDefaults: {} });
      await this.setup.mark('ai', 'pending');
    }
  }

  async refresh(id: string): Promise<Connection> {
    const { row, credential, save } = await this.credential(id);
    try {
      const models = await listModels(credential(), 'chat', { onCredentialChange: save });
      const embeddingModels = await listModels(credential(), 'embedding', { onCredentialChange: save }).catch(() => []);
      const [updated] = await this.db
        .update(aiConnections)
        .set({ models, embeddingModels })
        .where(eq(aiConnections.id, row.id))
        .returning();
      return view(updated ?? row);
    } catch (error) {
      throw new BadRequestException(aiErrorMessage(error));
    }
  }

  async test(ref: ModelRef): Promise<ModelTestResult> {
    const { credential, save } = await this.credential(ref.connectionId);
    return testModel(credential(), ref.model, { onCredentialChange: save });
  }

  async testEmbedding(ref: ModelRef) {
    const { credential, save } = await this.credential(ref.connectionId);
    return testEmbedding(credential(), ref.model, { onCredentialChange: save });
  }

  async defaults(): Promise<AiDefaults | null> {
    const value = (await this.settings.get()).aiDefaults as Partial<AiDefaults>;
    return value.assistantModel
      ? { assistantModel: value.assistantModel, backgroundModel: value.backgroundModel ?? null }
      : null;
  }

  async saveDefaults(input: AiDefaults): Promise<void> {
    await this.requireModel(input.assistantModel, 'models');
    if (input.backgroundModel) await this.requireModel(input.backgroundModel, 'models');
    await this.settings.update({ aiDefaults: input });
    await this.setup.mark('ai', 'done');
  }

  async requireModel(ref: ModelRef, list: 'models' | 'embeddingModels'): Promise<void> {
    const [row] = await this.db.select().from(aiConnections).where(eq(aiConnections.id, ref.connectionId));
    const models = (row?.[list] ?? []) as Model[];
    if (!models.some((model) => model.id === ref.model)) throw new BadRequestException('Choose an available model');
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
    if (!pending) throw new BadRequestException('This sign-in has expired. Start again.');
    let credential: Credential;
    try {
      credential = await finishChatGptSignIn(pending.attempt, pastedUrl);
    } catch (error) {
      throw new BadRequestException(aiErrorMessage(error));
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
      throw new BadRequestException(aiErrorMessage(error));
    }
  }

  async pollCopilot(attemptId: string): Promise<CopilotPoll> {
    const pending = this.copilot.get(attemptId);
    if (!pending) return { status: 'failed', message: 'This sign-in has expired. Start again.' };
    const result = await pollCopilotSignIn(pending.attempt).catch((error: unknown) => ({
      status: 'failed' as const,
      message: aiErrorMessage(error),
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

  // The stored credential, and a way to keep a refreshed one.
  private async credential(id: string) {
    const [row] = await this.db.select().from(aiConnections).where(eq(aiConnections.id, id));
    if (!row) throw new NotFoundException('This connection no longer exists');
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
