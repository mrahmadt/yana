import { AiError, type VideoRequest } from '@app/ai';
import type { ModelRef } from '@app/contracts';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { and, eq, lt, ne } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import type { Db } from '../db';
import { videoJobs } from '../db/schema';
import { NotFoundException } from '../errors';
import { noteError } from '../quiet-errors';
import { DB } from '../tokens';

const CHECK_MS = 5_000;
// The longest that a video may take.
const LIMIT_MS = 30 * 60_000;
// How long an ended job's row stays.
const KEPT_MS = 24 * 3_600_000;
const RESTARTED = 'Yana restarted while it was being started. Ask for it again.';

export type VideoRow = typeof videoJobs.$inferSelect;
export type NewVideo = Pick<
  typeof videoJobs.$inferInsert,
  'id' | 'userId' | 'assistantId' | 'replyId' | 'callId' | 'attempt' | 'name' | 'description'
>;
export type VideoEnd = { bytes: Buffer } | { failed: string };

// Whether to ask again later, rather than give the video up.
const passing = (error: unknown) =>
  error instanceof AiError &&
  (error.code === 'network' || error.code === 'rate_limited' || (error.status !== undefined && error.status >= 500));

// The videos that assistants make. The provider makes one in the background; this asks every few seconds how each is,
// also after a restart of Yana, and tells the chat when it ends (`ended`, set by the chat service).
@Injectable()
export class VideoJobs implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Videos');
  private readonly starting = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private checking: Promise<void> | null = null;
  private readonly closing = new AbortController();
  // False when it had ended already, as when the person stopped it.
  ended: ((row: VideoRow, end: VideoEnd) => Promise<boolean>) | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AiService) private readonly ai: AiService,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.check(), CHECK_MS);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.closing.abort();
    await this.checking;
  }

  // Starts a video, once for each call: its row is saved before the paid request. 'busy': the assistant makes one
  // already, or the reply has made one. 'lost': Yana stopped during the request, which is not sent again.
  async start(job: NewVideo, request: VideoRequest, signal: AbortSignal): Promise<'started' | 'busy' | 'lost'> {
    const [before] = await this.db.select().from(videoJobs).where(eq(videoJobs.id, job.id));
    if (before) return before.providerJob ? 'started' : 'lost';
    const [other] = await this.db
      .select({ id: videoJobs.id })
      .from(videoJobs)
      .where(and(eq(videoJobs.replyId, job.replyId), ne(videoJobs.status, 'failed')))
      .limit(1);
    if (other) return 'busy';
    const ref = await this.ai.videoModel();
    if (!ref) throw new AiError('unsupported', 'Making videos is off, or no connection can make them now.');
    this.starting.add(job.id);
    try {
      // One runs at a time for each assistant (`video_jobs_running_idx`).
      const [row] = await this.db
        .insert(videoJobs)
        .values({ ...job, connectionId: ref.connectionId, model: ref.model })
        .onConflictDoNothing()
        .returning();
      if (!row) return 'busy';
      try {
        const providerJob = await this.ai.startVideo(ref, request, signal);
        await this.db.update(videoJobs).set({ providerJob }).where(eq(videoJobs.id, job.id));
      } catch (error) {
        await this.db.delete(videoJobs).where(eq(videoJobs.id, job.id));
        throw error;
      }
      return 'started';
    } finally {
      this.starting.delete(job.id);
    }
  }

  // One look at every running video. A look asked for during another one waits for it. Never throws.
  check(): Promise<void> {
    this.checking ??= this.look()
      .catch((error) => this.logger.warn(`Check failed: ${noteError('videos', error)}`))
      .finally(() => {
        this.checking = null;
      });
    return this.checking;
  }

  private async look() {
    // Read first: one being started has no id of the provider's yet, and may get it while the rows are read.
    const starting = new Set(this.starting);
    const running = await this.db.select().from(videoJobs).where(eq(videoJobs.status, 'running'));
    await Promise.all(
      running
        .filter(({ id }) => !starting.has(id) && !this.starting.has(id))
        .map((row) =>
          this.lookAt(row).catch((error) => {
            if (!this.closing.signal.aborted)
              this.logger.warn(`A video was not looked at: ${noteError('videos', error)}`);
          }),
        ),
    );
    await this.db
      .delete(videoJobs)
      .where(and(ne(videoJobs.status, 'running'), lt(videoJobs.endedAt, new Date(Date.now() - KEPT_MS))));
  }

  private async lookAt(row: VideoRow) {
    if (!row.providerJob) return void (await this.ended?.(row, { failed: RESTARTED }));
    const ref: ModelRef = { connectionId: row.connectionId, model: row.model };
    const { signal } = this.closing;
    try {
      const now = await this.ai.videoState(ref, row.providerJob, signal);
      if (now.state === 'running') {
        if (Date.now() - row.createdAt.getTime() < LIMIT_MS) return;
        if (await this.ended?.(row, { failed: 'It was not ready after 30 minutes.' })) await this.leave(row, true);
        return;
      }
      const end =
        now.state === 'failed' ? { failed: now.message } : { bytes: await this.ai.video(ref, now.url, signal) };
      const told = await this.ended?.(row, end);
      if (now.state === 'done' && told) await this.ai.recordVideo(ref, row, now);
      await this.leave(row, false);
    } catch (error) {
      if (signal.aborted) return;
      if (passing(error) && Date.now() - row.createdAt.getTime() < LIMIT_MS) return;
      if (error instanceof AiError) await this.ended?.(row, { failed: error.message });
      else if (error instanceof NotFoundException)
        await this.ended?.(row, { failed: 'The connection that was making it was removed.' });
      else throw error;
    }
  }

  // Stopped by the person: the provider stops too, where it can.
  async leave(row: VideoRow, stop: boolean): Promise<void> {
    if (!row.providerJob) return;
    await this.ai
      .leaveVideo({ connectionId: row.connectionId, model: row.model }, row.providerJob, stop)
      .catch((error) => this.logger.warn(`A provider was not told of a video’s end: ${noteError('videos', error)}`));
  }
}
