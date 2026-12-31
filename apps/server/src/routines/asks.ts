import type { ToolCall } from '@app/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import { savedOnce, waitApproval } from '../chat/durable';
import { ChatEvents } from '../chat/events';
import { messageEvent, messageView } from '../chat/message-view';
import { allowsAction, routineRequest } from '../chat/safety-check';
import { type AskedCall, onlyPerson, pluginOf, type RunTool, type ToolOutcome, wholeOf } from '../chat/tools';
import type { Config } from '../config';
import type { Db } from '../db';
import { approvals, chats, messages, routineRuns, routines, user } from '../db/schema';
import { looksLikeSecret } from '../memory/secret-like';
import { noteError } from '../quiet-errors';
import { CONFIG, DB } from '../tokens';
import { allowKey } from '../vault/tools';
import { dueInstant } from './clock';
import { deliver } from './delivery';
import { LONGEST_WAIT } from './failure';
import { outsideCall } from './tool';

// The run stops waiting this long before the routine's next time, so that it can still report before the next run.
const BEFORE_NEXT = 60_000;

export type AskingRun = {
  task: typeof routines.$inferSelect;
  runId: string;
  workflowId: string;
  zone: string;
  // Whether the run began with outside material: requests to its address.
  outside: boolean;
  // Told when the run waits for the person's answer.
  waits?: () => void;
};

type Opened = 'unasked' | 'ended' | { id: string; messageId: string; expiresAt: number };
type Why = 'person' | 'expired' | 'earlier' | 'ended' | 'cannot';
const WHY: Record<Why, string> = {
  person: 'The person chose Deny.',
  expired: 'The person did not answer in time.',
  earlier: 'This was not allowed earlier in this run.',
  ended: 'The run was stopped.',
  cannot: 'A routine cannot do this: it needs the person.',
};

// What a call that was not allowed gives the model. Not a failed check: the run goes on to its report.
const refusal = (why: Why, action: string): { allowed: false; result: ToolOutcome } => ({
  allowed: false,
  result: {
    output: {
      allowed: false,
      reason: WHY[why],
      note: 'It was not done. Do not try it again or in another way. Go on without it, and say plainly in the report what was not done and why.',
    },
    status: 'failed',
    summary: why === 'expired' ? `Not done, no answer in time: ${action}` : `Not allowed: ${action}`,
  },
});
export const notAllowed = ({ output }: ToolOutcome) =>
  Boolean(output && typeof output === 'object' && (output as { allowed?: boolean }).allowed === false);

// Which of these runs wait for the person's answer.
export async function askingRuns(db: Pick<Db, 'select'>, runIds: string[]): Promise<Set<string>> {
  if (!runIds.length) return new Set();
  const runId = sql<string>`${messages.routine}->>'runId'`;
  const rows = await db
    .select({ runId })
    .from(approvals)
    .innerJoin(messages, eq(messages.id, approvals.messageId))
    .where(and(eq(approvals.state, 'waiting'), sql`${messages.routine}->>'kind' = 'asks'`, inArray(runId, runIds)));
  return new Set(rows.map((row) => row.runId));
}

// A routine's run asks the person before it acts, by the same rules as a reply. Its card is a message of its own in the
// assistant's chat or in the group where it was asked for, and the run waits for the answer in its workflow, also across a restart.
@Injectable()
export class RoutineAsks {
  private readonly logger = new Logger('Routine asks');
  private closing = false;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(ChatEvents) private readonly events: ChatEvents,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  onModuleDestroy() {
    this.closing = true;
  }

  // The checks before the calls of one run, made again in the same order when it is recovered.
  gate(run: AskingRun) {
    const denied = new Set<string>();
    const always = new Set<string>();
    const cards = new Map<string, string>();
    let outsideFrom = run.outside ? 0 : Number.POSITIVE_INFINITY;
    let seq = 0;
    const approve = async (
      name: string,
      tool: RunTool,
      input: unknown,
      call: { id: string; step: number; ownRead: boolean },
    ): Promise<{ allowed: true } | { allowed: false; result: ToolOutcome }> => {
      const outside = call.ownRead || outsideFrom <= call.step;
      const ask = tool.approval?.(input, { outside, always }) ?? null;
      const runs = () => {
        if (outsideCall(name)) outsideFrom = Math.min(outsideFrom, call.step + 1);
        return { allowed: true as const };
      };
      if (!ask) return runs();
      if (onlyPerson(ask) || ask.cardAsk || ask.payAsk) return refusal('cannot', ask.action);
      const key = ask.as ?? name;
      if (denied.has(key)) return refusal('earlier', ask.action);
      const at = seq++;
      const opened: Opened = await savedOnce(`approval:${at}`, async () =>
        this.open(
          run,
          at,
          call.id,
          name,
          ask,
          ask.onceOnly ? null : await this.checked(run, ask),
          pluginOf(tool, input),
        ),
      );
      if (opened === 'unasked') {
        ask.unasked?.();
        return runs();
      }
      if (opened === 'ended') return refusal('ended', ask.action);
      cards.set(call.id, opened.messageId);
      await this.tell(run.task.userId, opened.messageId);
      run.waits?.();
      const answer = await waitApproval(opened.id, opened.expiresAt).catch((error) => {
        // The server stops: the run goes on from here after the start, so nothing more happens in this one.
        if (this.closing) return new Promise<never>(() => {});
        throw error;
      });
      // None by the deadline: it expires, unless someone answered at the last moment.
      if (!answer)
        await this.db
          .update(approvals)
          .set({ state: 'expired', how: 'expired', decidedAt: new Date() })
          .where(and(eq(approvals.id, opened.id), eq(approvals.state, 'waiting')));
      const [row] = await this.db
        .select({ state: approvals.state, how: approvals.how, always: approvals.always })
        .from(approvals)
        .where(eq(approvals.id, opened.id));
      if (row?.state === 'allowed') {
        if (row.always)
          always.add(ask.vault ? allowKey(ask.vault.itemId, ask.vault.use) : `${key}:${ask.pluginAccountId ?? ''}`);
        // Only a card that waits: a recovered run finds the call ended.
        await this.change(run.task.userId, opened.messageId, ['waiting'], {
          status: 'running',
          decision: row.always ? 'always' : 'allowed',
        });
        return runs();
      }
      denied.add(key);
      const refused = refusal(row?.how === 'person' ? 'person' : row?.how === 'stop' ? 'ended' : 'expired', ask.action);
      await this.change(run.task.userId, opened.messageId, ['waiting'], {
        status: 'failed',
        decision: row?.how === 'person' ? 'denied' : row?.how === 'stop' ? 'stopped' : 'expired',
        summary: refused.result.summary,
      });
      return refused;
    };
    // An allowed call has ended: its line in the chat says how.
    const ended = async (callId: string, outcome: ToolOutcome | undefined) => {
      const messageId = cards.get(callId);
      if (messageId && outcome)
        await this.change(run.task.userId, messageId, ['running'], {
          status: outcome.status,
          summary: outcome.summary,
          ...(outcome.plugin && { plugin: outcome.plugin }),
          ...(outcome.summaryKey && { summaryKey: outcome.summaryKey, summaryValues: outcome.summaryValues }),
        });
    };
    return { approve, ended };
  }

  // Auto's safety check, against the routine's own instructions: null in another mode. Any failure is a no.
  private async checked({ task, runId }: AskingRun, ask: AskedCall): Promise<boolean | null> {
    if ((await this.ai.approvalMode(await this.chosen(this.db, task.userId))) !== 'auto') return null;
    try {
      return await allowsAction(this.ai, routineRequest(task.message, wholeOf(ask)), {
        kind: 'judge',
        userId: task.userId,
        assistantId: task.assistantId,
        routineId: task.id,
        routineRunId: runId,
      });
    } catch (error) {
      this.logger.warn(`The safety check of an action failed: ${noteError('routines', error)}`);
      return false;
    }
  }

  // The mode that the person chose, or null when they never did.
  private async chosen(db: Pick<Db, 'select'>, userId: string) {
    const [person] = await db.select({ mode: user.approvalMode }).from(user).where(eq(user.id, userId));
    return person?.mode ?? null;
  }

  // The card and its request, once for the run's workflow; 'unasked' when the person's mode lets the call run without.
  private open(
    run: AskingRun,
    seq: number,
    callId: string,
    tool: string,
    ask: AskedCall,
    checked: boolean | null,
    plugin: Pick<ToolCall, 'plugin'> | undefined,
  ): Promise<Opened> {
    const { task, runId, workflowId, zone } = run;
    return this.db.transaction(async (tx) => {
      const [live] = await tx
        .select({ enabled: routines.enabled, done: routines.done, date: routines.date, time: routines.time })
        .from(routineRuns)
        .innerJoin(routines, eq(routines.id, routineRuns.routineId))
        .where(and(eq(routineRuns.id, runId), eq(routineRuns.status, 'running')));
      if (!live) return 'ended';
      // A person who never chose a mode has Auto while its check is there: only then was the call checked.
      const mode = (await this.chosen(tx, task.userId)) ?? (checked === null ? 'ask' : 'auto');
      if (!ask.onceOnly && (mode === 'never' || (mode === 'auto' && checked))) return 'unasked';
      const now = Date.now();
      const next =
        live.enabled && !live.done && live.date && live.time
          ? dueInstant(live.date, live.time, zone).getTime() - BEFORE_NEXT
          : Number.POSITIVE_INFINITY;
      const wait = Math.min(this.config.APPROVAL_WAIT_MS ?? LONGEST_WAIT, Math.max(BEFORE_NEXT, next - now));
      const { message } = await deliver(tx, task, '', {
        kind: 'asks',
        routineId: task.id,
        runId,
        name: task.name && !looksLikeSecret(task.name) ? task.name : null,
        timeZone: zone,
      });
      const [row] = await tx
        .insert(approvals)
        .values({
          messageId: message.id,
          attempt: 1,
          workflowId,
          seq,
          callId,
          tool,
          action: ask.action,
          detail: ask.detail ?? null,
          pluginToolId: ask.pluginToolId ?? null,
          pluginAccountId: ask.pluginAccountId ?? null,
          pluginRelease: ask.pluginRelease ?? null,
          vaultItemId: ask.vault?.itemId ?? null,
          vaultUse: ask.vault?.use ?? null,
          expiresAt: new Date(now + wait),
        })
        .returning({ id: approvals.id, expiresAt: approvals.expiresAt });
      if (!row) throw new Error('The request for approval was not saved');
      const card: ToolCall = {
        id: callId,
        name: tool,
        offset: 0,
        status: 'waiting',
        summary: `Waiting: ${ask.action}`,
        ...plugin,
        approval: {
          id: row.id,
          action: ask.action,
          ...(ask.detail && { detail: ask.detail }),
          ...((ask.pluginToolId || ask.vault) && !ask.again && !ask.onceOnly && { always: true as const }),
          ...(ask.vault && { vaultUse: ask.vault.use }),
          ...(ask.again && { again: true as const }),
          ...(checked === false && { unsure: true as const }),
          until: row.expiresAt.toISOString(),
        },
      };
      await tx
        .update(messages)
        .set({ tools: [card] })
        .where(eq(messages.id, message.id));
      return { id: row.id, messageId: message.id, expiresAt: row.expiresAt.getTime() };
    });
  }

  // Changes the call of a card while it is in one of the states `from`, and tells the open pages.
  private async change(
    userId: string,
    messageId: string,
    from: ToolCall['status'][],
    to: Pick<ToolCall, 'status' | 'plugin' | 'summaryKey' | 'summaryValues'> & {
      summary?: string;
      decision?: NonNullable<ToolCall['approval']>['decision'];
    },
  ) {
    const changed = await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(messages).where(eq(messages.id, messageId)).for('update');
      const [call] = (row?.tools ?? []) as ToolCall[];
      if (!call?.approval || !from.includes(call.status)) return false;
      const { decision, summary = call.approval.action, ...line } = to;
      const next: ToolCall = {
        ...call,
        ...line,
        summary,
        approval: { ...call.approval, ...(decision && { decision }) },
      };
      await tx
        .update(messages)
        .set({ tools: [next] })
        .where(eq(messages.id, messageId));
      return true;
    });
    if (changed) await this.tell(userId, messageId);
  }

  private async tell(userId: string, messageId: string) {
    const [row] = await this.db
      .select({ message: messages, chat: chats })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(eq(messages.id, messageId));
    if (row) this.events.publish(userId, messageEvent(row.chat, messageView(row.message)));
  }

  // The run has ended or was stopped: a card of it that still waits asks no more.
  async close(runId: string) {
    const rows = await this.db
      .select({ id: messages.id, userId: chats.userId })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(sql`${messages.routine}->>'kind' = 'asks' and ${messages.routine}->>'runId' = ${runId}`);
    for (const { id, userId } of rows) {
      await this.db
        .update(approvals)
        .set({ state: 'denied', how: 'stop', decidedAt: new Date() })
        .where(and(eq(approvals.messageId, id), eq(approvals.state, 'waiting')));
      await this.change(userId, id, ['waiting'], {
        status: 'failed',
        decision: 'stopped',
        summary: 'Not done: the routine was stopped',
      });
      await this.change(userId, id, ['running'], {
        status: 'failed',
        summary: 'The routine ended before this was done',
      });
    }
  }
}
