import { statfs } from 'node:fs/promises';
import { availableParallelism, totalmem } from 'node:os';
import {
  type CheckStatus,
  type FirstAssistant,
  OPTIONAL_STEPS,
  type OptionalStep,
  type ServerBasics,
  type SetupProgress,
  type SetupStatus,
  type StepState,
  type SystemCheck,
  TRACKED_STEPS,
  type TrackedStep,
} from '@app/contracts';
import { type Said, say, untranslated } from '@app/text';
import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { Config } from '../config';
import type { Db } from '../db';
import { assistants, spaces } from '../db/schema';
import type { SecretBox } from '../secret-box';
import { SettingsStore } from '../settings/settings-store';
import { CONFIG, DB, SECRET_BOX } from '../tokens';
import { hasUsers } from './links';

type SetupState = { steps?: Partial<Record<TrackedStep, StepState>>; finishedAt?: string };

const GB = 1024 ** 3;

@Injectable()
export class SetupService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
  ) {}

  async status(): Promise<SetupStatus> {
    const row = await this.settings.get();
    const state = row.setup as SetupState;
    return {
      state: !(await hasUsers(this.db)) ? 'needs-admin' : state.finishedAt ? 'finished' : 'in-progress',
      serverName: row.name,
    };
  }

  async progress(): Promise<SetupProgress> {
    const row = await this.settings.get();
    const state = row.setup as SetupState;
    const steps = Object.fromEntries(TRACKED_STEPS.map((step) => [step, state.steps?.[step] ?? 'pending'])) as Record<
      TrackedStep,
      StepState
    >;
    return {
      steps,
      finished: Boolean(state.finishedAt),
      serverName: row.name,
      timeZone: row.timeZone,
      mobileDownloadUrl: this.config.MOBILE_DOWNLOAD_URL,
    };
  }

  async mark(step: TrackedStep, value: StepState): Promise<void> {
    const row = await this.settings.get();
    const state = row.setup as SetupState;
    await this.settings.update({ setup: { ...state, steps: { ...state.steps, [step]: value } } });
  }

  async later(step: OptionalStep): Promise<void> {
    if (!OPTIONAL_STEPS.includes(step)) return;
    const progress = await this.progress();
    // A step that is already set up stays set up.
    if (progress.steps[step] !== 'done') await this.mark(step, 'later');
  }

  async saveServer(basics: ServerBasics): Promise<void> {
    await this.settings.update({ name: basics.name, timeZone: basics.timeZone });
    await this.mark('server', 'done');
  }

  async finish(): Promise<void> {
    const row = await this.settings.get();
    const state = row.setup as SetupState;
    if (!state.finishedAt) await this.settings.update({ setup: { ...state, finishedAt: new Date().toISOString() } });
  }

  async checks(): Promise<SystemCheck[]> {
    const checks: SystemCheck[] = [];
    const add = (id: string, label: Said, status: CheckStatus, required: boolean, detail: Said) =>
      checks.push({
        id,
        label: label.message,
        labelKey: label.textKey,
        status,
        required,
        detail: detail.message,
        detailKey: detail.textKey,
        detailValues: detail.textValues,
      });
    const database = say('checks.database');
    try {
      await this.db.execute(sql`select 1`);
      add('database', database, 'passed', true, say('checks.connected'));
    } catch {
      add('database', database, 'failed', true, say('checks.databaseAway'));
    }
    let sealed = false;
    try {
      sealed = this.box.open(this.box.seal('check')) === 'check';
    } catch {}
    add(
      'encryption',
      say('checks.encryption'),
      sealed ? 'passed' : 'failed',
      true,
      say(sealed ? 'checks.encryptionWorks' : 'checks.encryptionFails'),
    );
    const cpus = availableParallelism();
    const enough = cpus >= 2;
    add(
      'cpu',
      say('checks.cores'),
      enough ? 'passed' : 'warning',
      false,
      enough ? say('checks.manyCores', { count: cpus }) : say('checks.fewCores', { number: cpus }),
    );
    const memory = totalmem() / GB;
    const size = `${memory.toFixed(1)} GB`;
    add(
      'memory',
      say('checks.memory'),
      memory >= 4 ? 'passed' : 'warning',
      false,
      memory >= 4 ? untranslated(size) : say('checks.littleMemory', { size }),
    );
    const storage = say('checks.storage');
    try {
      const disk = await statfs('/');
      const free = (disk.bavail * disk.bsize) / GB;
      if (free >= 10) add('disk', storage, 'passed', false, say('checks.free', { size: `${free.toFixed(0)} GB` }));
      else add('disk', storage, 'warning', false, say('checks.littleFree', { size: `${free.toFixed(1)} GB` }));
    } catch {
      add('disk', storage, 'warning', false, say('checks.notMeasured'));
    }
    return checks;
  }

  // The first space, Personal, and its main assistant. Saving again updates the same assistant.
  async firstAssistant(userId: string): Promise<(FirstAssistant & { id: string }) | null> {
    const [row] = await this.db
      .select({
        id: assistants.id,
        name: assistants.name,
        personality: assistants.personality,
        kite: assistants.kite,
        photo: assistants.photo,
        instructions: assistants.instructions,
        about: assistants.about,
      })
      .from(spaces)
      .innerJoin(assistants, eq(assistants.id, spaces.mainAssistantId))
      .where(eq(spaces.userId, userId))
      .limit(1);
    if (!row) return null;
    return { ...row, personality: (row.personality as FirstAssistant['personality']) ?? null };
  }

  async saveFirstAssistant(userId: string, input: FirstAssistant): Promise<void> {
    const existing = await this.firstAssistant(userId);
    if (existing) {
      await this.db.update(assistants).set(input).where(eq(assistants.id, existing.id));
    } else {
      await this.db.transaction(async (tx) => {
        const [space] = await tx.insert(spaces).values({ userId, name: 'Personal' }).returning({ id: spaces.id });
        if (!space) throw new Error('The space was not created');
        const [assistant] = await tx
          .insert(assistants)
          .values({ userId, spaceId: space.id, ...input })
          .returning({ id: assistants.id });
        if (!assistant) throw new Error('The assistant was not created');
        await tx.update(spaces).set({ mainAssistantId: assistant.id }).where(eq(spaces.id, space.id));
      });
    }
    await this.mark('assistant', 'done');
  }
}
