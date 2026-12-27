import { AiError } from '@app/ai';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { and, count, eq } from 'drizzle-orm';
import { ASK_FLOW, enqueueAsk, workflowState } from '../chat/durable';
import type { AllowedAddresses } from '../chat/web-addresses';
import type { Config } from '../config';
import type { Db } from '../db';
import { backgroundAsks } from '../db/schema';
import { OpenWorkService } from '../open-work/open-work.service';
import { noteError } from '../quiet-errors';
import { runTransaction } from '../routines/run-transaction';
import { CONFIG, DB } from '../tokens';
import { AskFailure, AskWork, BACKGROUND_MAX, type Handoff, type TeamMember } from './ask';

// How long a background ask may take, unless the server says less (the tests).
const BACKGROUND_ASK_MS = 30 * 60_000;
const TITLE_MAX = 120;

export type BackgroundRow = typeof backgroundAsks.$inferSelect;
// How a background ask ended: its answer, or why it has none.
export type BackgroundEnd = { answer: string } | { failed: string };

// Bound before DBOS launches, as the routine runner is.
let runner: BackgroundAsks;
DBOS.registerWorkflow(async (askId: string) => runner.execute(askId), { name: ASK_FLOW });

// The asks of the main assistant that run in the background: each in a workflow of its own, which goes on after a
// restart (the asked assistant's turn then starts again). Its end goes to the main assistant's chat (`ended`, set by
// the chat service): a notice, and the follow-up that answers it.
@Injectable()
export class BackgroundAsks implements OnModuleDestroy {
  private readonly live = new Map<string, AbortController>();
  // The turns that replies stopped waiting for, which their workflows take on in this process (after a restart, the
  // turn starts again).
  private readonly handed = new Map<string, Handoff>();
  private readonly logger = new Logger('Background asks');
  // Set when the server is closing: an ask in progress writes nothing more, and DBOS starts it again at the next start.
  private closing = false;
  ended: ((row: BackgroundRow, end: BackgroundEnd) => Promise<boolean>) | null = null;
  addresses: ((replyId: string) => Promise<AllowedAddresses | null>) | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AskWork) private readonly asks: AskWork,
    @Inject(OpenWorkService) private readonly openWork: OpenWorkService,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    runner = this;
  }

  onModuleDestroy() {
    this.closing = true;
  }

  // Started from the main assistant's reply, once for each call (`id`): 'busy' when BACKGROUND_MAX run in the space.
  async start(
    context: { userId: string; spaceId: string; mainId: string; replyId: string },
    member: TeamMember,
    task: string,
    ids: { id: string; callId: string },
    handoff?: Handoff,
  ): Promise<'started' | 'busy'> {
    // One that exists already runs its own turn: a second one is not kept.
    const [existing] = await this.db.select().from(backgroundAsks).where(eq(backgroundAsks.id, ids.id));
    if (existing) {
      handoff?.controller.abort();
      // A replayed start may find its row without its open work item yet.
      await this.track(ids.id, context, member.name, task);
      return 'started';
    }
    if (handoff) this.handed.set(ids.id, handoff);
    const started = await runTransaction(this.db, async (tx, client) => {
      const [existing] = await tx.select().from(backgroundAsks).where(eq(backgroundAsks.id, ids.id));
      if (existing) return 'started' as const;
      const [running] = await tx
        .select({ n: count() })
        .from(backgroundAsks)
        .where(and(eq(backgroundAsks.spaceId, context.spaceId), eq(backgroundAsks.status, 'running')));
      if ((running?.n ?? 0) >= BACKGROUND_MAX) return 'busy' as const;
      await tx.insert(backgroundAsks).values({
        id: ids.id,
        userId: context.userId,
        spaceId: context.spaceId,
        mainId: context.mainId,
        assistantId: member.id,
        task,
        replyId: context.replyId,
        callId: ids.callId,
      });
      await enqueueAsk(client, ids.id);
      return 'started' as const;
    }).catch((error) => {
      this.handed.delete(ids.id);
      throw error;
    });
    if (started === 'started') await this.track(ids.id, context, member.name, task);
    else this.handed.delete(ids.id);
    return started;
  }

  // The item in the main assistant's open work; none when the list is full.
  private async track(id: string, context: { userId: string; mainId: string }, name: string, task: string) {
    const [row] = await this.db.select().from(backgroundAsks).where(eq(backgroundAsks.id, id));
    if (row?.status !== 'running' || row.openWorkId) return;
    const prefix = `Waiting for ${name}: `;
    const whole = `${prefix}${task.replace(/\s+/g, ' ').trim()}`;
    const title = whole.length > TITLE_MAX ? `${whole.slice(0, TITLE_MAX - 1)}…` : whole;
    const added = await this.openWork.add(context.mainId, context.userId, { title }).catch(() => null);
    // Only an item that it added is its own: one already there stays when the ask is stopped.
    if (added && 'change' in added && added.change === 'added')
      await this.db.update(backgroundAsks).set({ openWorkId: added.item.id }).where(eq(backgroundAsks.id, id));
  }

  async execute(askId: string): Promise<void> {
    const [row] = await this.db.select().from(backgroundAsks).where(eq(backgroundAsks.id, askId));
    if (!row) return;
    // Ended before a restart: only its open work item may still be open.
    if (row.status !== 'running') {
      if (row.status !== 'stopped' && row.openWorkId) await this.openWork.setStatus(row.mainId, row.openWorkId, 'done');
      return;
    }
    const end = await DBOS.runStep(() => this.perform(row), { name: 'perform' });
    await DBOS.runStep(() => this.finish(row, end), { name: 'finish' });
  }

  private async perform(row: BackgroundRow): Promise<BackgroundEnd | null> {
    const handoff = this.handed.get(row.id);
    this.handed.delete(row.id);
    const controller = handoff?.controller ?? new AbortController();
    this.live.set(row.id, controller);
    const limit = AbortSignal.timeout(this.config.BACKGROUND_ASK_MS ?? BACKGROUND_ASK_MS);
    // The limit ends a turn that was handed on, too.
    limit.addEventListener('abort', () => controller.abort(), { once: true });
    try {
      // Answered already, before a restart: the same answer, and nothing runs again.
      const saved = await this.asks.answered(row.userId, row.assistantId, row.id);
      if (saved !== null) return { answer: saved };
      const main = await this.asks.mainName(row.mainId);
      const allowed = handoff || this.config.WEB_ADDRESS_RULE === 'off' ? null : await this.addresses?.(row.replyId);
      const answer = handoff
        ? await handoff.working
        : await this.asks.perform(
            row.userId,
            row.spaceId,
            row.assistantId,
            { by: main, replyId: row.replyId },
            row.task,
            AbortSignal.any([controller.signal, limit]),
            allowed ? async (url) => allowed.find(url) : undefined,
          );
      if (this.closing) return new Promise<never>(() => {});
      await this.asks.deliver(
        { userId: row.userId, mainId: row.mainId, mainName: main },
        row.assistantId,
        row.id,
        row.task,
        answer,
        handoff?.direct,
      );
      return { answer };
    } catch (error) {
      if (this.closing) return new Promise<never>(() => {});
      if (limit.aborted) return { failed: 'It did not finish within 30 minutes.' };
      if (controller.signal.aborted) return null;
      if (error instanceof AskFailure || error instanceof AiError)
        return { failed: `It could not answer: ${error.message}` };
      this.logger.error(`A background ask failed: ${noteError('chat', error)}`);
      return { failed: 'It could not answer.' };
    } finally {
      this.live.delete(row.id);
      // A turn handed on that this did not wait to the end of stops too.
      controller.abort();
    }
  }

  // Stopped (null): nothing more. Otherwise the main assistant's chat is told, and its open work item is done.
  private async finish(row: BackgroundRow, end: BackgroundEnd | null): Promise<void> {
    if (!end || !this.ended) return;
    const told = await this.ended(row, end);
    const [now] = await this.db.select().from(backgroundAsks).where(eq(backgroundAsks.id, row.id));
    if (told && now?.openWorkId) await this.openWork.setStatus(row.mainId, now.openWorkId, 'done');
  }

  // From a timer: an ask whose workflow ended without its end (it failed in a step) ends as failed, so that its line
  // and the limit do not stay on running; ended workflows are deleted, with the answers that their steps kept.
  async sweep(): Promise<void> {
    const running = await this.db.select().from(backgroundAsks).where(eq(backgroundAsks.status, 'running'));
    for (const row of running) {
      if (this.live.has(row.id)) continue;
      const state = await workflowState(`ask:${row.id}`);
      if (state === 'PENDING' || state === 'ENQUEUED') continue;
      // Usually its end failed after the answer was delivered: that answer, then.
      const answer = await this.asks.answered(row.userId, row.assistantId, row.id);
      await this.finish(row, answer !== null ? { answer } : { failed: 'It stopped unexpectedly.' });
    }
    const ended = await DBOS.listWorkflows({
      workflowName: ASK_FLOW,
      status: ['SUCCESS', 'ERROR', 'CANCELLED', 'MAX_RECOVERY_ATTEMPTS_EXCEEDED'],
      limit: 200,
    });
    if (ended.length) await DBOS.deleteWorkflows(ended.map((row) => row.workflowID));
  }

  // Stop, by the person: the ask ends here, and its item leaves the main assistant's open work.
  async stopped(row: BackgroundRow): Promise<void> {
    this.live.get(row.id)?.abort();
    this.handed.get(row.id)?.controller.abort();
    this.handed.delete(row.id);
    if (row.openWorkId) await this.openWork.remove(row.mainId, row.openWorkId);
  }
}
