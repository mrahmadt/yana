import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { and, desc, eq, isNotNull, isNull, lt, ne, or } from 'drizzle-orm';
import type { Db } from '../db';
import { computerJobs, routineRuns } from '../db/schema';
import { noteError } from '../quiet-errors';
import { DB } from '../tokens';
import { ComputerServiceError, type JobAnswer } from './client';
import { ComputersService } from './computers.service';

const CHECK_MS = 10_000;
// How long an ended job stays in the list, with its output on the computer.
const KEPT_MS = 24 * 3_600_000;

export type JobRow = typeof computerJobs.$inferSelect;
// How a job ended. `output` is the end of it, as the computer gave it: the vault's values are still in it.
export type JobEnd = {
  status: 'done' | 'failed' | 'stopped';
  exitCode: number | null;
  output: string;
  ended?: 'timedout' | 'toolarge' | 'lost';
};

const asleep = (error: unknown) => error instanceof ComputerServiceError && error.code === 'asleep';

// Commands that go on in the background of the assistants' computers. The computer runs them; this looks every few
// seconds how they are, also after a restart of Yana, and tells the chat when one ends (`ended`, set by the chat
// service).
@Injectable()
export class ComputerJobs implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Background jobs');
  private timer: NodeJS.Timeout | null = null;
  private checking: Promise<void> | null = null;
  ended: ((row: JobRow, end: JobEnd) => Promise<boolean>) | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ComputersService) private readonly computers: ComputersService,
  ) {}

  onApplicationBootstrap() {
    if (!this.computers.on) return;
    this.timer = setInterval(() => void this.check(), CHECK_MS);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.checking;
  }

  async started(
    job: Pick<JobRow, 'id' | 'userId' | 'assistantId' | 'replyId' | 'callId' | 'command' | 'createdAt'> & {
      runId?: string;
    },
  ) {
    await this.db.insert(computerJobs).values(job);
  }

  // The assistant's jobs that run, and those that ended in the last day; the newest first. Not those of a routine's run.
  list(assistantId: string): Promise<JobRow[]> {
    return this.db
      .select()
      .from(computerJobs)
      .where(and(eq(computerJobs.assistantId, assistantId), isNull(computerJobs.runId)))
      .orderBy(desc(computerJobs.createdAt))
      .limit(50);
  }

  // The end of a job's output; null when the computer no longer has it.
  async read(job: JobRow): Promise<string | null> {
    const answer = await this.computers.jobs(job.assistantId, 'read', [job.id]).catch((error) => {
      if (asleep(error)) return null;
      throw error;
    });
    return answer && answer.jobs[0]?.state !== 'lost' ? (answer.output ?? '') : null;
  }

  // Ends a job on its computer. Its row and its line are the caller's to change.
  async stop(job: JobRow): Promise<void> {
    await this.computers.jobs(job.assistantId, 'stop', [job.id]).catch((error) => {
      if (!asleep(error)) throw error;
    });
  }

  // Ends the jobs of routines' runs that have ended or were stopped: nobody waits for them. The next look
  // finds them stopped. Never throws.
  async stopLeft(): Promise<void> {
    if (!this.computers.on) return;
    try {
      const left = await this.db
        .select({ job: computerJobs })
        .from(computerJobs)
        .leftJoin(routineRuns, eq(routineRuns.id, computerJobs.runId))
        .where(
          and(
            eq(computerJobs.status, 'running'),
            isNotNull(computerJobs.runId),
            or(isNull(routineRuns.id), ne(routineRuns.status, 'running')),
          ),
        );
      for (const { job } of left) await this.stop(job);
    } catch (error) {
      this.logger.warn(`Could not stop the job of a routine: ${noteError('computers', error)}`);
    }
  }

  // One look at every running job. A look asked for during another one waits for it. Never throws.
  check(): Promise<void> {
    this.checking ??= this.look()
      .catch((error) => {
        noteError('computers', error);
        this.logger.warn(`Check failed: ${error instanceof Error ? error.message : error}`);
      })
      .finally(() => {
        this.checking = null;
      });
    return this.checking;
  }

  private async look() {
    const running = await this.db.select().from(computerJobs).where(eq(computerJobs.status, 'running'));
    const byAssistant = Map.groupBy(running, (row) => row.assistantId);
    await Promise.all(
      [...byAssistant].map(([assistantId, rows]) =>
        this.lookAt(assistantId, rows).catch((error) => {
          // The computer service is away: the next look asks again.
          if (error instanceof ComputerServiceError) return;
          noteError('computers', error);
          this.logger.warn(`Jobs of ${assistantId}: ${error instanceof Error ? error.message : error}`);
        }),
      ),
    );
    await this.clear();
  }

  private async lookAt(assistantId: string, rows: JobRow[]) {
    const answer = await this.computers
      .jobs(
        assistantId,
        'state',
        rows.map((row) => row.id),
      )
      .catch((error): JobAnswer => {
        if (asleep(error)) return { jobs: [] };
        throw error;
      });
    for (const row of rows) {
      const job = answer.jobs.find((each) => each.id === row.id);
      if (job?.state === 'running') continue;
      const output = !job || job.state === 'lost' ? null : await this.read(row);
      if (!job || output === null)
        await this.ended?.(row, { status: 'failed', exitCode: null, output: '', ended: 'lost' });
      else if (job.state === 'stopped') await this.ended?.(row, { status: 'stopped', exitCode: null, output });
      else
        await this.ended?.(row, {
          status: job.state === 'done' && job.code === 0 ? 'done' : 'failed',
          exitCode: job.code,
          output,
          ...((job.state === 'timedout' || job.state === 'toolarge') && { ended: job.state }),
        });
    }
  }

  private async clear() {
    const old = await this.db
      .delete(computerJobs)
      .where(and(ne(computerJobs.status, 'running'), lt(computerJobs.endedAt, new Date(Date.now() - KEPT_MS))))
      .returning({ id: computerJobs.id, assistantId: computerJobs.assistantId });
    for (const [assistantId, rows] of Map.groupBy(old, (row) => row.assistantId))
      await this.computers
        .jobs(
          assistantId,
          'remove',
          rows.slice(0, 200).map((row) => row.id),
        )
        .catch(() => {});
  }
}
