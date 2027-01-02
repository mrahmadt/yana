import { statfs } from 'node:fs/promises';
import { availableParallelism, totalmem } from 'node:os';
import {
  defaultKite,
  type FirstAssistant,
  type FirstAssistantView,
  OPTIONAL_STEPS,
  type OptionalStep,
  type SetupProgress,
  type SetupServer,
  type SetupStatus,
  type StepState,
  type SystemCheck,
  TRACKED_STEPS,
  type TrackedStep,
} from '@app/contracts';
import { DEFAULT_SEARCH } from '@app/search';
import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { Config } from '../config';
import type { Db } from '../db';
import { assistants, spaces, user } from '../db/schema';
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
      publicUrl: this.config.PUBLIC_URL,
      backupDir: this.config.BACKUP_DIR,
      timeZone: row.timeZone,
      analytics: (row.analytics as { on?: boolean } | null)?.on === true,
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

  async saveServer({ name, timeZone, analytics }: SetupServer): Promise<void> {
    await this.settings.update({ name, timeZone, ...(analytics !== undefined && { analytics: { on: analytics } }) });
    await this.mark('server', 'done');
  }

  // Nobody is asked about web search: a new server starts with the default engines.
  async finish(): Promise<void> {
    const row = await this.settings.get();
    const state = row.setup as SetupState;
    if (state.finishedAt) return;
    await this.settings.update({
      setup: { ...state, finishedAt: new Date().toISOString() },
      search: row.search ?? DEFAULT_SEARCH,
    });
  }

  async checks(): Promise<SystemCheck[]> {
    const checks: SystemCheck[] = [];
    try {
      await this.db.execute(sql`select 1`);
      checks.push({ id: 'database', label: 'Database', status: 'passed', required: true, detail: 'Connected' });
    } catch {
      checks.push({
        id: 'database',
        label: 'Database',
        status: 'failed',
        required: true,
        detail: 'Yana cannot reach its database. Check that the postgres container is running.',
      });
    }
    try {
      const ok = this.box.open(this.box.seal('check')) === 'check';
      checks.push({
        id: 'encryption',
        label: 'Encryption key',
        status: ok ? 'passed' : 'failed',
        required: true,
        detail: ok ? 'Secrets can be sealed and read' : 'Check SECRETS_KEY in .env.',
      });
    } catch {
      checks.push({
        id: 'encryption',
        label: 'Encryption key',
        status: 'failed',
        required: true,
        detail: 'Check SECRETS_KEY in .env.',
      });
    }
    const cpus = availableParallelism();
    checks.push({
      id: 'cpu',
      label: 'Processor cores',
      status: cpus >= 2 ? 'passed' : 'warning',
      required: false,
      detail: cpus >= 2 ? `${cpus} cores` : `${cpus} core. Assistant computers need at least 2.`,
    });
    const memory = totalmem() / GB;
    checks.push({
      id: 'memory',
      label: 'Memory',
      status: memory >= 4 ? 'passed' : 'warning',
      required: false,
      detail:
        memory >= 4 ? `${memory.toFixed(1)} GB` : `${memory.toFixed(1)} GB. Assistant computers need at least 4 GB.`,
    });
    try {
      const disk = await statfs('/');
      const free = (disk.bavail * disk.bsize) / GB;
      checks.push({
        id: 'disk',
        label: 'Free storage',
        status: free >= 10 ? 'passed' : 'warning',
        required: false,
        detail: free >= 10 ? `${free.toFixed(0)} GB free` : `${free.toFixed(1)} GB free. Keep at least 10 GB free.`,
      });
    } catch {
      checks.push({ id: 'disk', label: 'Free storage', status: 'warning', required: false, detail: 'Not measured' });
    }
    return checks;
  }

  // The main assistant of the person's first space. Without one, the space, Personal, is made with this assistant; asking
  // again changes nothing.
  async firstAssistant(userId: string, input: FirstAssistant): Promise<FirstAssistantView> {
    return this.db.transaction(async (tx) => {
      // Two pages that ask at once get the same one.
      await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('update');
      const shown = { id: assistants.id, name: assistants.name, kite: assistants.kite, photo: assistants.photo };
      const [existing] = await tx
        .select(shown)
        .from(spaces)
        .innerJoin(assistants, eq(assistants.id, spaces.mainAssistantId))
        .where(eq(spaces.userId, userId))
        .orderBy(spaces.createdAt)
        .limit(1);
      if (existing) return { ...existing, kite: existing.kite ?? defaultKite(existing.id) };
      const [space] = await tx.insert(spaces).values({ userId, name: 'Personal' }).returning({ id: spaces.id });
      if (!space) throw new Error('The space was not created');
      const [made] = await tx
        .insert(assistants)
        .values({ userId, spaceId: space.id, ...input })
        .returning(shown);
      if (!made) throw new Error('The assistant was not created');
      await tx.update(spaces).set({ mainAssistantId: made.id }).where(eq(spaces.id, space.id));
      return { ...made, kite: made.kite ?? defaultKite(made.id) };
    });
  }
}
