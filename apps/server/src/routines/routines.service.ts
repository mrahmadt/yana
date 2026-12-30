import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  type AssistantWork,
  isPageFailure,
  isToolFailure,
  type LocalMinute,
  type ModelRef,
  PAGE_CHECK,
  type PageWatch,
  PageWatchSchema,
  type PlaceRoutine,
  PlaceRoutineInputSchema,
  type PluginCheck,
  type PluginEventCheck,
  type Reminder,
  type ReminderDraft,
  ReminderInputSchema,
  type Repeat,
  RepeatSchema,
  ROUTINE_LIMIT,
  type RoutineMessage,
  type RoutinePreview,
  RoutinePreviewSchema,
  type RoutineProposal,
  type RoutineSchedule,
  type RoutinesView,
  routineOrder,
  type ToolCall,
  type WorkDraft,
  WorkInputSchema,
  type WorkPlan,
} from '@app/contracts';
import { PageError } from '@app/search';
import { untranslated } from '@app/text';
import { Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq, getTableColumns, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { ChatEvents } from '../chat/events';
import { messageEvent, messageView } from '../chat/message-view';
import { changedKey, releaseFailure } from '../chat/plugin-release';
import { type ToolOutcome, toolLine } from '../chat/tools';
import type { Config } from '../config';
import type { Db } from '../db';
import {
  assistants,
  chats,
  groupMembers,
  groups,
  messages,
  openWork,
  places,
  routineChanges,
  routineEvents,
  routineRuns,
  routines,
  serverSettings,
  spaces,
  user,
  writerId,
} from '../db/schema';
import { BadRequestException, ConflictException, NotFoundException } from '../errors';
import { parseBody } from '../http';
import { looksLikeSecret } from '../memory/secret-like';
import { itemIdOf, shortId } from '../open-work/open-work.service';
import { ReplayUnavailable } from '../plugins/events';
import type { ServerChoice } from '../plugins/server-tools';
import { CONFIG, DB } from '../tokens';
import { askingRuns } from './asks';
import { atPlaces, type PlaceDraft, placeValues, placeWords } from './at-place';
import { dueInstant, localMinute } from './clock';
import { dropWaiting, writesThere } from './delivery';
import { type Look, lookAt, pageProblem } from './page-watch';
import { CheckProblem, sameCheck } from './plugin-check';
import { PluginChecks } from './plugin-checks';
import { assigned } from './plugin-events';
import { intervalStart, pattern, schedule } from './schedule';
import type { RoutineCommand } from './tool';
import { RoutineWork } from './work';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type EventBaseline = { check: PluginEventCheck; cursor: string };
async function forgetReceipts(tx: Tx, id: string) {
  await tx
    .delete(routineEvents)
    .where(and(eq(routineEvents.routineId, id), eq(routineEvents.source, 'mcp'), sql`${routineEvents.body} is null`));
}
function beginEvents(cursor: string, every: number, now: Date): Partial<typeof routines.$inferInsert> {
  return {
    watchText: JSON.stringify({ revision: randomUUID(), cursor }),
    watchState: { at: now.toISOString(), found: 'first', says: false, failures: 0, failingSince: null },
    nextCheckAt: new Date(now.getTime() + every * 60_000),
  };
}
export type RoutineOwner = { userId: string; assistantId: string };
export type ChatWrite = RoutineOwner & {
  // The group's chat that the reply is in: a routine made there writes there.
  groupId: string | null;
  replyId: string;
  workflowId: string;
  step: number;
  callId: string;
  sentAt: Date;
  signal: AbortSignal;
  listBudget?: () => number;
  // The address to open for a page that the model names, as for its web tools; null for one it made up. Without it (the
  // server's WEB_ADDRESS_RULE is off), any public address.
  allowedPage?: (url: string) => Promise<string | null>;
  // The plugin tool that this reply has by that name.
  pluginTool?: (name: string) => ServerChoice | undefined;
};
// Minutes between two checks of a program, unless the person says otherwise.
const PROGRAM_EVERY = 60;
type Changes = ReminderDraft | { enabled: boolean };
type Clock = { timeZone: string; now: Date };
const fields = {
  id: routines.id,
  name: routines.name,
  message: routines.message,
  // Only scheduled rows have a date and time.
  date: sql<string>`${routines.date}`,
  time: sql<string>`${routines.time}`,
  start: routines.start,
  repeat: routines.repeat,
  occurrenceId: routines.occurrenceId,
  enabled: routines.enabled,
  done: routines.done,
  openWorkId: routines.openWorkId,
};
// Without the kept text of a watched page (or the marks of a plugin's items), which only its checks read.
const { watchText: _text, ...listed } = getTableColumns(routines);
type Listed = Omit<typeof routines.$inferSelect, 'watchText'>;
export const mine = ({ userId, assistantId }: RoutineOwner) =>
  and(eq(routines.userId, userId), eq(routines.assistantId, assistantId));
// Those with a schedule, an address or neither; the routines that start at a saved place are in at-place.ts.
const timed = isNull(routines.placeEvent);
const remindersOf = (owner: RoutineOwner) => and(mine(owner), eq(routines.kind, 'reminder'), timed);
export const missing = () => new NotFoundException('routines.gone');
const stale = () => new ConflictException('routines.stale');
const match = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
// Where a routine writes, for the model.
const groupChat = (group: { name: string }) => `the group chat ${JSON.stringify(group.name)}`;
const sensitive = (row: Pick<Reminder, 'name' | 'message'>) => looksLikeSecret(`${row.name ?? ''} ${row.message}`);

// A model can repeat the shortened field it read while changing only the time.
function fullField(value: string | undefined, original: string | null | undefined, limit: number) {
  if (value === undefined) return original;
  return original && original.length > limit && value.trim() === original.slice(0, limit).trim() ? original : value;
}

function upcoming(start: LocalMinute, repeat: Repeat, { timeZone, now }: Clock) {
  return schedule(start, repeat, timeZone, now).next.map((slot) => slot.at.toISOString());
}

// If the space moved west, a minute already delivered can look like it is still ahead. Never go
// backwards from the stored next minute for the same pattern, even on resume.
function fromPending(row: LocalMinute, clock: Clock): Clock {
  const earliest = dueInstant(row.date, row.time, clock.timeZone).getTime() - 1;
  return { ...clock, now: new Date(Math.max(earliest, clock.now.getTime())) };
}

function view<T extends RoutineSchedule>(row: T, clock: Clock): T & { next?: string[] } {
  return !row.done && row.start && row.repeat
    ? { ...row, next: upcoming(row.start, row.repeat, fromPending(row, clock)) }
    : row;
}

function nextTime(start: LocalMinute, repeat: Repeat | null | undefined, { timeZone, now }: Clock) {
  if (!repeat) {
    if (dueInstant(start.date, start.time, timeZone) <= now) throw new BadRequestException('routines.chooseFuture');
    return { date: start.date, time: start.time };
  }
  const [next] = schedule(start, repeat, timeZone, now).next;
  if (!next) throw new BadRequestException('routines.anotherStart');
  return { date: next.date, time: next.time };
}

// JSONB can reorder keys. Weekdays are sorted before storing, so their selection order doesn't count as an edit.
const ruleKey = (r?: Repeat | null) => (r ? JSON.stringify(r, Object.keys(r).sort()) : null);
function sameSchedule(row: RoutineSchedule, start: LocalMinute, repeat?: Repeat | null) {
  const previous = row.start ?? row;
  return previous.date === start.date && previous.time === start.time && ruleKey(row.repeat) === ruleKey(repeat);
}

function definition(row: RoutineSchedule | null, draft: ReminderDraft, clock: Clock) {
  const repeat = draft.repeat === undefined ? (row?.repeat ?? null) : draft.repeat;
  if (repeat && 'days' in repeat) repeat.days?.sort((a, b) => a - b);
  const start = { date: draft.date, time: draft.time };
  const same = row && sameSchedule(row, start, repeat);
  if (!same && draft.version && draft.version !== row?.occurrenceId) throw stale();
  if (repeat) parseBody(RoutinePreviewSchema, { ...start, repeat });
  const when = same && row ? { date: row.date, time: row.time } : nextTime(start, repeat, clock);
  if (
    !same &&
    repeat &&
    draft.expectedNext &&
    Date.parse(draft.expectedNext) !== dueInstant(when.date, when.time, clock.timeZone).getTime()
  )
    throw new ConflictException('routines.nextChanged');
  return {
    ...when,
    repeat,
    start: repeat ? start : null,
    message: draft.message,
    name: draft.name,
    ...(!same && row?.done && { done: false, enabled: true }),
  };
}

function timing(row: Listed): RoutineSchedule | null {
  const { date, time, start, repeat, enabled, done, occurrenceId } = row;
  return date && time ? { date, time, start, repeat, enabled, done, occurrenceId } : null;
}

// Why a page cannot be watched, when it is saved or proposed.
const pageError = (error: PageError) => {
  const { reason } = pageProblem(error, false);
  if (reason === 'page_down') return 'routines.pageDown' as const;
  return reason === 'page_gone' ? ('routines.pageGone' as const) : ('routines.pageUnreadable' as const);
};

// A card's check without what is only shown.
const checkIn = ({ found: _found, ...check }: NonNullable<WorkPlan['check']>): PluginCheck => check;

// The chat card and the actual write use the same local schedule and reporting rules.
// `made`: a plugin's check from a chat's proposal, the only place that makes one.
function workValues(row: typeof routines.$inferSelect | null, draft: WorkDraft, clock: Clock, made?: PluginCheck) {
  if (draft.version && draft.version !== row?.occurrenceId) throw stale();
  if (sensitive(draft)) throw new BadRequestException('routines.secretInInstructions');
  const prior = row && timing(row);
  const { message, name } = draft;
  // One trigger: a schedule, the address, a page, a plugin's check, or none (by hand only). A new one replaces the old one.
  const webhook = draft.webhook ?? (draft.schedule || draft.watch || made ? false : (row?.webhook ?? false));
  const other = !!draft.schedule || webhook || !!made;
  const watch = draft.watch === undefined ? (other ? null : (row?.watch ?? null)) : draft.watch;
  if (draft.check && !row?.pluginCheck) throw stale();
  const kept = other || watch || draft.check === null ? null : (row?.pluginCheck ?? null);
  const check = made ?? (kept && { ...kept, every: draft.check?.every ?? kept.every });
  const sameTool = !!check && sameCheck(check, row?.pluginCheck);
  const samePage = !!watch && row?.watch?.url === watch.url && row.watch.phrase === watch.phrase;
  const same = samePage || sameTool;
  const standing = webhook
    ? row?.webhook
    : watch || check
      ? !!(watch ? row?.watch : row?.pluginCheck) && (same || !row?.autoPaused)
      : null;
  const when =
    webhook || watch || check
      ? null
      : draft.schedule === undefined
        ? prior
        : draft.schedule && definition(prior, { ...draft.schedule, message, name }, clock);
  // Others can start it, and what they write reaches its run; and it was started by the same ones before.
  const byOthers = webhook || !!watch || !!check;
  const sameStart = webhook ? row?.webhook : watch ? row?.watch?.url === watch.url : sameTool;
  const onlyWhenNeeded = draft.onlyWhenNeeded ?? row?.onlyWhenNeeded ?? false;
  const endAfterReport = draft.endAfterReport ?? row?.endAfterReport ?? false;
  if (endAfterReport && (!(when?.repeat || watch || check) || !onlyWhenNeeded))
    throw new BadRequestException('routines.onlyMatching');
  return {
    message,
    name,
    onlyWhenNeeded,
    endAfterReport,
    date: when?.date ?? null,
    time: when?.time ?? null,
    repeat: when?.repeat ?? null,
    start: when?.start ?? null,
    // One that was already started this way keeps its switch, unless its checks paused it and it has another page now.
    enabled: when
      ? (when.enabled ?? prior?.enabled ?? true)
      : standing === null
        ? false
        : standing
          ? !!row?.enabled
          : true,
    done: when ? (when.done ?? prior?.done ?? false) : false,
    webhook,
    // The same page or check keeps what was seen: only another one starts with a new first look.
    watch,
    pluginCheck: check,
    ...(!same && { watchState: null, watchText: null }),
    nextCheckAt: watch || check ? clock.now : null,
    // A filter is about the items of one check: it goes with it.
    ...((check || row?.pluginCheck) && !sameTool && { hookFilter: null, hookIgnored: 0, hookIgnoredAt: null }),
    // Leaving the address forgets its key and secrets: coming back starts with none.
    hookKey: webhook ? row?.hookKey : null,
    hookGithub: webhook ? row?.hookGithub : null,
    hookStandard: webhook ? row?.hookStandard : null,
    // Left out keeps the task's model: the chat never sets one. Null goes back to the assistant's.
    model: draft.model === undefined ? row?.model : draft.model,
    // Left out keeps the setting: the chat never sets it.
    openWork: draft.openWork ?? row?.openWork ?? false,
    // Allowed for those who can start it: another kind of start, another page or another check asks again.
    computer: byOthers && (draft.computer ?? (sameStart && row?.computer) ?? false),
    files: byOthers && (draft.files ?? (sameStart && row?.files) ?? false),
  };
}

function planOf(
  row: Omit<
    ReturnType<typeof workValues>,
    | 'hookKey'
    | 'hookGithub'
    | 'hookStandard'
    | 'hookFilter'
    | 'hookIgnored'
    | 'hookIgnoredAt'
    | 'model'
    | 'watchState'
    | 'watchText'
    | 'nextCheckAt'
  >,
  clock: Clock,
): WorkPlan {
  const { date, time, repeat, name, message, onlyWhenNeeded, endAfterReport, done, webhook, watch, pluginCheck } = row;
  const start = row.start ?? (date && time ? { date, time } : null);
  const next =
    !date || !time || !start || done
      ? []
      : repeat
        ? upcoming(start, repeat, fromPending({ date, time }, clock))
        : [dueInstant(date, time, clock.timeZone).toISOString()];
  return {
    name,
    message,
    onlyWhenNeeded,
    endAfterReport,
    webhook,
    ...(watch && { watch }),
    ...(pluginCheck && { check: pluginCheck }),
    paused: (!!start || webhook || !!watch || !!pluginCheck) && !row.enabled && !done,
    done,
    schedule: start ? { date: start.date, time: start.time, repeat, next } : null,
  };
}

function chatTime(input: RoutineCommand, before: RoutineSchedule | null, sentAt: Date, timeZone: string) {
  const repeat =
    input.repeat === undefined ? (before?.repeat ?? null) : parseBody(RepeatSchema.nullable(), input.repeat);
  const previous = repeat ? (before?.start ?? before) : before;
  if (repeat?.kind === 'interval' && repeat.until && !input.time && !previous)
    throw new BadRequestException(untranslated('Ask what time the repeating window starts.'));
  if (input.minutes && (input.date || input.time || repeat))
    throw new BadRequestException(untranslated('Choose either a date and time, a repeat or a one-time delay.'));
  const initial =
    repeat?.kind === 'interval' && !repeat.until && !previous && !input.time
      ? intervalStart(sentAt, repeat, timeZone)
      : previous;
  const stamp = localMinute(new Date(sentAt.getTime() + (input.minutes ?? 0) * 60000), timeZone);
  return {
    date: input.minutes
      ? stamp.slice(0, 10)
      : (input.date ?? initial?.date ?? (repeat ? stamp.slice(0, 10) : undefined)),
    time: input.minutes ? stamp.slice(11) : (input.time ?? initial?.time ?? (repeat ? '09:00' : undefined)),
    repeat,
  };
}

function switched(row: RoutineSchedule, enabled: boolean, clock: Clock) {
  if (row.done && enabled) throw new BadRequestException('routines.editToSetAgain');
  return {
    enabled,
    ...(enabled && nextTime(row.start ?? row, row.repeat, row.repeat ? fromPending(row, clock) : clock)),
  };
}

function whenSaved(row: Reminder, clock: Clock) {
  if (!row.repeat || !row.start) return `${row.date} ${row.time} (${clock.timeZone})`;
  const dates = upcoming(row.start, row.repeat, fromPending(row, clock)).map((at) =>
    localMinute(new Date(at), clock.timeZone),
  );
  return `${pattern(row.repeat, row.start.time)}. ${row.enabled ? 'Next' : 'If resumed'}: ${dates.join(', ')} (${clock.timeZone})`;
}

// Keep a small, non-sensitive receipt, not the model's input. The receipt id never goes to the model.
function reported(
  change: typeof routineChanges.$inferSelect,
  assistantId: string,
  line: Pick<ToolOutcome, 'summary'> = { summary: change.summary },
  due?: Pick<NonNullable<ToolCall['reminder']>, 'at' | 'timeZone' | 'item' | 'changed'>,
): ToolOutcome {
  const summary = change.undone ? 'Reminder change undone.' : change.summary;
  return {
    status: 'done',
    ...(change.undone ? { summary } : line),
    output: { id: change.routineId, result: summary },
    reminder: {
      id: change.routineId,
      assistantId,
      ...(change.occurrenceId && { receiptId: change.id }),
      ...(change.undone && { undone: true }),
      ...due,
    },
  };
}

@Injectable()
export class RoutinesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ChatEvents) private readonly events: ChatEvents,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(PluginChecks) private readonly checks: PluginChecks,
    @Inject(RoutineWork) private readonly runner: RoutineWork,
  ) {}

  async clock(db: Pick<Db, 'select'>, { userId, assistantId }: RoutineOwner, lock = false) {
    const zone = sql<string>`coalesce(${spaces.timeZone}, ${user.timeZone}, ${serverSettings.timeZone})`;
    const query = db
      .select({ timeZone: zone })
      .from(assistants)
      .innerJoin(spaces, eq(spaces.id, assistants.spaceId))
      .innerJoin(user, eq(user.id, assistants.userId))
      .innerJoin(serverSettings, eq(serverSettings.id, 1))
      .where(and(eq(assistants.id, assistantId), eq(assistants.userId, userId)));
    // Keep all three sources of the reviewed time zone stable until the decision commits.
    const [row] = await (lock ? query.for('share') : query);
    if (!row) throw new NotFoundException('routines.assistantGone');
    return { timeZone: row.timeZone, now: new Date() };
  }

  async preview(
    owner: RoutineOwner,
    input: LocalMinute & { repeat?: Repeat | null; version?: string },
  ): Promise<RoutinePreview> {
    const clock = await this.clock(this.db, owner);
    if (input.version && input.repeat) {
      const [row] = await this.db
        .select(fields)
        .from(routines)
        .where(and(mine(owner), eq(routines.occurrenceId, input.version)));
      if (row?.date && row.time && sameSchedule(row, input, input.repeat))
        return { timeZone: clock.timeZone, next: upcoming(input, input.repeat, fromPending(row, clock)) };
    }
    const next = input.repeat
      ? upcoming(input, input.repeat, clock)
      : [dueInstant(input.date, input.time, clock.timeZone).toISOString()];
    return { timeZone: clock.timeZone, next };
  }

  // 404 unless the assistant, and the task when there is one, is the person's.
  async ensureOwned(owner: RoutineOwner, id: string | null) {
    await this.clock(this.db, owner);
    if (!id) return;
    const [row] = await this.db
      .select({ id: routines.id })
      .from(routines)
      .where(and(mine(owner), eq(routines.id, id)));
    if (!row) throw missing();
  }

  async list(owner: RoutineOwner): Promise<RoutinesView> {
    const clock = await this.clock(this.db, owner);
    const reminders = await this.reminders(owner, clock);
    const tasks = await this.tasks(this.db, owner, clock);
    const [assistant] = await this.db
      .select({ paused: assistants.routinesPaused })
      .from(assistants)
      .where(and(eq(assistants.id, owner.assistantId), eq(assistants.userId, owner.userId)));
    return {
      timeZone: clock.timeZone,
      paused: !!assistant?.paused,
      routines: [...reminders.routines, ...tasks].sort(routineOrder),
      atPlaces: await atPlaces(this.db, owner),
    };
  }

  // Pause all for this assistant. Each routine keeps its own switch, and runs in progress finish. Requests waiting at
  // an address are dropped, as for a single pause. On resume, repeating times that passed meanwhile are skipped; a
  // one-time routine that came due meanwhile fires once, late, as after the server was off.
  async pauseAll(owner: RoutineOwner, paused: boolean): Promise<RoutinesView> {
    const resumed = new Map<string, EventBaseline>();
    if (!paused) {
      const checks = await this.db
        .select({ id: routines.id, check: routines.pluginCheck })
        .from(routines)
        .innerJoin(assistants, eq(assistants.id, routines.assistantId))
        .where(
          and(
            mine(owner),
            eq(assistants.routinesPaused, true),
            eq(routines.enabled, true),
            eq(routines.done, false),
            sql`${routines.pluginCheck}->>'delivery' is not null`,
          ),
        );
      // Bound simultaneous connections as in the ordinary watch sweep.
      for (let i = 0; i < checks.length; i += 10) {
        await Promise.allSettled(
          checks.slice(i, i + 10).map(async ({ id, check }) => {
            if (check?.delivery) resumed.set(id, await this.baseline(owner, check));
          }),
        );
      }
    }
    await this.db.transaction(async (tx) => {
      const [assistant] = await tx
        .select({ paused: assistants.routinesPaused })
        .from(assistants)
        .where(and(eq(assistants.id, owner.assistantId), eq(assistants.userId, owner.userId)))
        .for('update');
      if (!assistant) throw new NotFoundException('routines.assistantGone');
      if (assistant.paused === paused) return;
      await tx.update(assistants).set({ routinesPaused: paused }).where(eq(assistants.id, owner.assistantId));
      const rows = await tx
        .select()
        .from(routines)
        .where(and(mine(owner), eq(routines.enabled, true), eq(routines.done, false)))
        .for('update');
      if (paused) {
        for (const row of rows) {
          if (row.webhook || row.pluginCheck?.delivery) await dropWaiting(tx, row.id);
          if (row.pluginCheck?.delivery)
            await tx.update(routines).set({ occurrenceId: randomUUID() }).where(eq(routines.id, row.id));
        }
        return;
      }
      const clock = await this.clock(tx, owner);
      for (const row of rows) {
        if (row.pluginCheck?.delivery) {
          const baseline = resumed.get(row.id);
          if (baseline && sameCheck(row.pluginCheck, baseline.check) && (await assigned(tx, owner, row.pluginCheck))) {
            await forgetReceipts(tx, row.id);
            await tx
              .update(routines)
              .set({
                occurrenceId: randomUUID(),
                ...beginEvents(
                  baseline.cursor,
                  row.pluginCheck.delivery === 'push' ? 0 : row.pluginCheck.every,
                  clock.now,
                ),
              })
              .where(eq(routines.id, row.id));
          } else
            await tx
              .update(routines)
              .set({ occurrenceId: randomUUID(), enabled: false, autoPaused: true, causes: ['tool_down'] })
              .where(eq(routines.id, row.id));
          continue;
        }
        if (!row.date || !row.time || !row.start || !row.repeat) continue;
        if (dueInstant(row.date, row.time, clock.timeZone) > clock.now) continue;
        const [next] = schedule(row.start, row.repeat as Repeat, clock.timeZone, clock.now).next;
        if (next)
          await tx
            .update(routines)
            .set({ date: next.date, time: next.time, occurrenceId: randomUUID() })
            .where(eq(routines.id, row.id));
      }
    });
    return this.list(owner);
  }

  private async tasks(
    db: Pick<Db, 'select'>,
    owner: RoutineOwner,
    clock: Clock,
    id?: string,
  ): Promise<AssistantWork[]> {
    const tasks = await db
      .select({
        task: listed,
        runId: routineRuns.id,
        retryAt: routineRuns.retryAt,
        runFailure: routineRuns.failure,
        lastStatus: routineRuns.status,
        lastFired: routineRuns.firedAt,
        lastFinished: routineRuns.finishedAt,
        group: { id: groups.id, name: groups.name },
      })
      .from(routines)
      .leftJoin(groupMembers, writesThere)
      .leftJoin(groups, eq(groups.id, groupMembers.groupId))
      .leftJoin(
        routineRuns,
        eq(
          routineRuns.id,
          sql`(select id from ${routineRuns} latest where latest.routine_id=${routines.id} order by (latest.status='running') desc,latest.fired_at desc limit 1)`,
        ),
      )
      .where(and(mine(owner), eq(routines.kind, 'work'), timed, id ? eq(routines.id, id) : undefined));
    const asking = await askingRuns(
      db,
      tasks.flatMap(({ runId, lastStatus }) => (runId && lastStatus === 'running' ? [runId] : [])),
    );
    return tasks.map(({ task, runId, retryAt, runFailure, lastStatus, lastFired, lastFinished, group }) => {
      const { id, name, message, onlyWhenNeeded, endAfterReport, occurrenceId } = task;
      const when = timing(task);
      return {
        id,
        name,
        message,
        onlyWhenNeeded,
        endAfterReport,
        occurrenceId,
        kind: 'work',
        ...(group && { group }),
        running: lastStatus === 'running' ? runId : null,
        ...(runId && asking.has(runId) && { asks: true as const }),
        retryAt: retryAt?.toISOString() ?? null,
        waitingFor: lastStatus === 'running' && retryAt ? runFailure : null,
        failures: task.failures,
        failure: task.causes[0] ?? null,
        autoPaused: task.autoPaused,
        lastStatus,
        lastRunAt: (lastFinished ?? lastFired)?.toISOString() ?? null,
        webhook: task.webhook,
        watch: task.watch,
        check: task.pluginCheck,
        lastCheck: task.watchState && {
          at: task.watchState.at,
          found: task.watchState.found,
          ...(task.watchState.gapAt && { gapAt: task.watchState.gapAt }),
          says: task.watchState.says,
        },
        enabled: task.enabled,
        hasKey: !!task.hookKey,
        model: (task.model as ModelRef | null) ?? null,
        // Set by the controller, which knows what the connections offer.
        modelMissing: false,
        openWork: task.openWork,
        computer: task.computer,
        files: task.files,
        hasGithub: !!task.hookGithub,
        hasStandard: !!task.hookStandard,
        refused: task.hookRefused,
        refusedAt: task.hookRefusedAt?.toISOString() ?? null,
        ignored: task.hookIgnored,
        ignoredAt: task.hookIgnoredAt?.toISOString() ?? null,
        filtered: !!task.hookFilter,
        schedule: when ? view(when, clock) : null,
      };
    });
  }

  private async reminders(owner: RoutineOwner, clock: Clock) {
    const rows = await this.db
      .select({ ...fields, openWorkTitle: openWork.title, group: { id: groups.id, name: groups.name } })
      .from(routines)
      .leftJoin(groupMembers, writesThere)
      .leftJoin(groups, eq(groups.id, groupMembers.groupId))
      .leftJoin(openWork, eq(openWork.id, routines.openWorkId))
      .where(remindersOf(owner))
      .orderBy(routines.date, routines.time, routines.id);
    return {
      timeZone: clock.timeZone,
      routines: rows.map(({ openWorkTitle, group, ...row }) => ({
        ...view(row, clock),
        ...(group && { group }),
        ...(openWorkTitle !== null && { openWorkTitle }),
      })),
    };
  }

  // The reminders of an assistant's open items, for the Open work page: one per item, while it waits or is paused.
  async itemReminders(owner: RoutineOwner) {
    const clock = await this.clock(this.db, owner);
    const rows = await this.db
      .select(fields)
      .from(routines)
      .where(and(remindersOf(owner), eq(routines.done, false), sql`${routines.openWorkId} is not null`));
    const reminders = new Map<string, RoutineSchedule>();
    for (const { id: _, name: _name, message: _message, openWorkId, ...row } of rows.map((row) => view(row, clock)))
      if (openWorkId) reminders.set(openWorkId, row);
    return { timeZone: clock.timeZone, reminders };
  }

  // Serialize duplicate checks and the last slot with all other writes for this assistant.
  private async lock(tx: Tx, owner: RoutineOwner) {
    const [assistant] = await tx
      .select({ id: assistants.id })
      .from(assistants)
      .where(and(eq(assistants.userId, owner.userId), eq(assistants.id, owner.assistantId)))
      .for('update');
    if (!assistant) throw new NotFoundException('routines.assistantGone');
  }

  private async find(tx: Tx, owner: RoutineOwner, id: string) {
    const [row] = await tx
      .select(fields)
      .from(routines)
      .where(and(remindersOf(owner), eq(routines.id, id)))
      .for('update');
    if (!row) throw missing();
    return row;
  }

  // An open item of this assistant, by the id the model read in <open_work>.
  private async openItem(tx: Tx, owner: RoutineOwner, id: string) {
    const prefix = itemIdOf(id);
    const open = await tx
      .select({ id: openWork.id, title: openWork.title })
      .from(openWork)
      .where(and(eq(openWork.assistantId, owner.assistantId), eq(openWork.status, 'open')))
      .orderBy(openWork.createdAt);
    const found = prefix ? open.filter((row) => row.id.startsWith(prefix)) : [];
    if (found.length === 1 && found[0]) return found[0];
    throw new BadRequestException(
      untranslated(
        open.length
          ? `No open item has that id. Use one of: ${open.map((row) => `[${shortId(row.id)}] ${row.title}`).join('; ')}.`
          : 'No open item has that id: open work is empty.',
      ),
    );
  }

  private async room(tx: Tx, owner: RoutineOwner) {
    const [total] = await tx.select({ n: count() }).from(routines).where(mine(owner));
    if (total && total.n >= ROUTINE_LIMIT) throw new BadRequestException('routines.full');
  }

  // Run now takes the same row lock before creating a running row. A saved instruction cannot change
  // while it is being used, including during recovery after a restart.
  private async idle(tx: Tx, owner: RoutineOwner, id: string) {
    const [item] = await tx
      .select()
      .from(routines)
      .where(and(mine(owner), eq(routines.id, id)))
      .for('update');
    if (!item) throw missing();
    const [active] = await tx
      .select({ id: routineRuns.id })
      .from(routineRuns)
      .where(and(eq(routineRuns.routineId, id), eq(routineRuns.status, 'running')));
    if (active) throw new ConflictException('routines.stopFirst');
    const [waiting] = await tx
      .select({ id: routineEvents.id })
      .from(routineEvents)
      .where(and(eq(routineEvents.routineId, id), eq(routineEvents.claimed, false)))
      .limit(1);
    if (waiting) throw new ConflictException('routines.requestsWaiting');
    return item;
  }

  private async work(
    tx: Tx,
    owner: RoutineOwner,
    row: typeof routines.$inferSelect | null,
    draft: WorkDraft | { enabled: boolean },
    clock: Clock,
    made?: PluginCheck,
    groupId: string | null = null,
    baseline?: EventBaseline,
  ): Promise<AssistantWork> {
    if (row && row.kind !== 'work') throw missing();
    const prior = row && timing(row);
    let values: Partial<typeof routines.$inferInsert>;
    if ('enabled' in draft) {
      if (row?.webhook || row?.nextCheckAt) values = row.enabled === draft.enabled ? {} : { enabled: draft.enabled };
      else if (!prior) throw missing();
      else values = prior.enabled === draft.enabled ? {} : switched(prior, draft.enabled, clock);
    } else values = workValues(row, draft, clock, made);
    // A deliberate restart begins a new streak. A mere edit never reactivates a paused schedule or address.
    if (row && values.enabled && !row.enabled) {
      values = { ...values, failures: 0, causes: [], autoPaused: false };
      // Its next check compares with the last look before the pause. The count of failed checks starts again.
      const state = 'watchState' in values ? null : row.watchState;
      if (row.nextCheckAt && values.nextCheckAt !== null)
        values = {
          ...values,
          nextCheckAt: clock.now,
          ...(state && { watchState: { ...state, failures: 0, failingSince: null } }),
        };
    } else if (values.date === null && !values.webhook && !values.nextCheckAt) {
      values.autoPaused = false;
      if (row?.nextCheckAt)
        values.causes = row.causes.filter((cause) => !isPageFailure(cause) && !isToolFailure(cause));
    }
    // Only the owner's explicit switch may renew a list's key or settings.
    // A proposal, a normal edit and a queued run keep their original generation.
    if (
      'enabled' in draft &&
      draft.enabled &&
      row &&
      !row.enabled &&
      row.pluginCheck &&
      !row.pluginCheck.delivery &&
      (row.pluginCheck.release?.credentialRevision !== undefined || row.pluginCheck.release?.configuration)
    ) {
      const check = row.pluginCheck;
      const target = await this.checks.listTarget(owner.assistantId, check, tx);
      const release = target?.choice.release;
      if (
        !release ||
        release.image !== check.release?.image ||
        (check.release.credentialRevision !== undefined && release.credentialRevision === undefined)
      )
        throw stale();
      if (
        changedKey(check.release, release) ||
        !isDeepStrictEqual(release.configuration, check.release.configuration)
      ) {
        const [active] = await tx
          .select({ id: routineRuns.id })
          .from(routineRuns)
          .where(and(eq(routineRuns.routineId, row.id), eq(routineRuns.status, 'running')))
          .limit(1);
        if (active) throw new ConflictException('routines.stopFirst');
        await dropWaiting(tx, row.id);
        values = { ...values, pluginCheck: { ...check, release }, watchText: null, watchState: null };
      }
    }
    const subscription = values.pluginCheck === undefined ? row?.pluginCheck : values.pluginCheck;
    const model = values.model === undefined ? row?.model : values.model;
    if (
      subscription &&
      (values.enabled ?? row?.enabled) &&
      (!row?.enabled ||
        !sameCheck(subscription, row.pluginCheck) ||
        !isDeepStrictEqual(model, row.model) ||
        (values.message !== undefined && values.message !== row.message))
    ) {
      if (
        !subscription.delivery &&
        subscription.release &&
        (await releaseFailure(tx, owner.userId, subscription.accountId, subscription.release))
      )
        throw stale();
      await this.runner.checkCapacity(
        { ...owner, groupId: row?.groupId ?? groupId },
        subscription,
        (model as ModelRef | null) ?? null,
        values.message ?? row?.message ?? '',
        clock,
      );
    }
    if (subscription?.delivery && (values.watchText === null || (values.enabled && !row?.enabled))) {
      if (!baseline || !sameCheck(subscription, baseline.check) || !(await assigned(tx, owner, subscription)))
        throw stale();
      Object.assign(
        values,
        beginEvents(baseline.cursor, subscription.delivery === 'push' ? 0 : subscription.every, clock.now),
      );
    }
    if (row?.pluginCheck?.delivery && values.enabled === false) await dropWaiting(tx, row.id);
    if (row?.pluginCheck?.delivery && values.watchText !== undefined) await forgetReceipts(tx, row.id);
    // Requests that wait were sent for the routine as it was.
    if (row?.webhook && Object.keys(values).length) await dropWaiting(tx, row.id);
    let id = row?.id;
    if (row) {
      if (Object.keys(values).length)
        await tx
          .update(routines)
          .set({ ...values, occurrenceId: randomUUID() })
          .where(and(mine(owner), eq(routines.id, row.id)));
    } else {
      if ('enabled' in draft) throw missing();
      await this.room(tx, owner);
      id = randomUUID();
      await tx.insert(routines).values({ ...owner, groupId, id, kind: 'work', message: draft.message, ...values });
    }
    const [task] = await this.tasks(tx, owner, clock, id);
    if (!task) throw missing();
    return task;
  }

  // Reads a page before a task that watches it is saved: one that cannot be read is refused, with the reason.
  private async look(watch: PageWatch): Promise<Look> {
    if (looksLikeSecret(watch.url)) throw new BadRequestException('routines.secretInAddress');
    try {
      return await lookAt(watch, this.config.WEB_ALLOW_LOOPBACK === true);
    } catch (error) {
      if (error instanceof PageError) throw new BadRequestException(pageError(error));
      throw error;
    }
  }

  private async lookBefore(owner: RoutineOwner, id: string | null, watch: PageWatch) {
    await this.ensureOwned(owner, id);
    const [row] = id ? await this.db.select({ watch: routines.watch }).from(routines).where(eq(routines.id, id)) : [];
    if (row?.watch?.url !== watch.url) await this.look(watch);
  }

  private async baseline(owner: RoutineOwner, check: PluginEventCheck) {
    try {
      const page = await this.checks.poll(owner, check, null);
      if (!page.events.length && !page.hasMore && !page.truncated) return { check, cursor: page.cursor };
    } catch (error) {
      if (error instanceof CheckProblem && error.reason === 'tool_sign_in')
        throw new ConflictException('plugins.needsSignIn', { server: check.plugin });
      if (error instanceof CheckProblem && error.reason === 'tool_gone')
        throw new ConflictException('routines.eventChanged');
      if (!(error instanceof ReplayUnavailable)) throw new ConflictException('routines.eventDown');
    }
    throw new ConflictException('routines.eventReplay');
  }

  async write(owner: RoutineOwner, id: string | null, change: Changes | WorkDraft): Promise<Reminder | AssistantWork> {
    // Outside the transaction: a slow site holds no lock.
    if ('watch' in change && change.watch) await this.lookBefore(owner, id, change.watch);
    let baseline: EventBaseline | undefined;
    if (id && 'enabled' in change && change.enabled) {
      const [prior] = await this.db
        .select({ check: routines.pluginCheck })
        .from(routines)
        .where(and(mine(owner), eq(routines.id, id), eq(routines.enabled, false)));
      if (prior?.check?.delivery) baseline = await this.baseline(owner, prior.check);
    }
    return this.db.transaction(async (tx) => {
      await this.lock(tx, owner);
      const clock = await this.clock(tx, owner);
      if ('kind' in change && change.kind === 'work')
        return this.work(tx, owner, id ? await this.idle(tx, owner, id) : null, change, clock);
      if (id && 'enabled' in change) {
        // An address, a watched page or a plugin's check can be paused while it runs: the run finishes, and nothing more starts.
        const [hook] = await tx
          .select()
          .from(routines)
          .where(and(mine(owner), eq(routines.id, id), or(eq(routines.webhook, true), isNotNull(routines.nextCheckAt))))
          .for('update');
        if (hook) return this.work(tx, owner, hook, change, clock, undefined, null, baseline);
        const item = await this.idle(tx, owner, id);
        if (item.kind === 'work') return this.work(tx, owner, item, change, clock);
      }
      const before = id ? await this.find(tx, owner, id) : null;
      return view(await this.apply(tx, owner, before, change, clock, randomUUID()), clock);
    });
  }

  // Adds, edits or switches a routine that starts at a saved place.
  async writeAtPlace(owner: RoutineOwner, id: string | null, change: PlaceDraft | { enabled: boolean }) {
    return this.db.transaction(async (tx) => {
      await this.lock(tx, owner);
      return this.atPlace(tx, owner, id, change);
    });
  }

  private async atPlace(
    tx: Tx,
    owner: RoutineOwner,
    id: string | null,
    change: PlaceDraft | { enabled: boolean },
    groupId: string | null = null,
  ): Promise<PlaceRoutine> {
    // As an address, one can be paused while it runs.
    const [row] = !id
      ? []
      : 'enabled' in change
        ? await tx
            .select()
            .from(routines)
            .where(and(mine(owner), eq(routines.id, id)))
            .for('update')
        : [await this.idle(tx, owner, id)];
    if (id && (!row?.placeEvent || ('kind' in change && change.kind !== row.kind))) throw missing();
    const values = await placeValues(tx, owner, row ?? null, change);
    const saved = row?.id ?? randomUUID();
    if (row) {
      if (Object.keys(values).length) await tx.update(routines).set(values).where(eq(routines.id, row.id));
    } else {
      if ('enabled' in change) throw missing();
      await this.room(tx, owner);
      await tx
        .insert(routines)
        .values({ ...owner, groupId, id: saved, kind: change.kind, message: change.message, ...values });
    }
    const [view] = await atPlaces(tx, owner, saved);
    if (!view) throw missing();
    return view;
  }

  private async apply(
    tx: Tx,
    owner: RoutineOwner,
    row: Reminder | null,
    change: Changes,
    clock: Clock,
    occurrenceId: string,
    // The item of open work that a reminder from the chat is for. Left out keeps the reminder's.
    item?: string,
    groupId: string | null = null,
  ): Promise<Reminder> {
    if (!row) {
      if ('enabled' in change) throw missing();
      const draft = definition(null, change, clock);
      await this.room(tx, owner);
      const [added] = await tx
        .insert(routines)
        .values({
          ...draft,
          userId: owner.userId,
          assistantId: owner.assistantId,
          occurrenceId,
          groupId,
          ...(item && { openWorkId: item }),
        })
        .returning(fields);
      if (!added) throw missing();
      return added;
    }
    let values: Partial<typeof routines.$inferInsert>;
    if ('enabled' in change) {
      if (row.enabled === change.enabled) return row;
      values = switched(row, change.enabled, clock);
    } else {
      const draft = definition(row, change, clock);
      if (
        row.name === draft.name &&
        row.message === draft.message &&
        row.date === draft.date &&
        row.time === draft.time &&
        row.start?.date === draft.start?.date &&
        row.start?.time === draft.start?.time &&
        ruleKey(row.repeat) === ruleKey(draft.repeat) &&
        (item === undefined || row.openWorkId === item)
      )
        return row;
      values = { ...draft, ...(item && { openWorkId: item }) };
    }
    const [saved] = await tx
      .update(routines)
      .set({ ...values, occurrenceId })
      .where(and(mine(owner), eq(routines.id, row.id)))
      .returning(fields);
    if (!saved) throw missing();
    return saved;
  }

  async remove(owner: RoutineOwner, id: string) {
    await this.db.transaction(async (tx) => {
      await this.lock(tx, owner);
      await this.idle(tx, owner, id);
      await this.erase(tx, owner, id);
    });
  }

  private async erase(tx: Tx, owner: RoutineOwner, id: string) {
    const [deleted] = await tx
      .delete(routines)
      .where(and(mine(owner), eq(routines.id, id)))
      .returning({ id: routines.id });
    if (!deleted) throw missing();
    await tx.update(routineChanges).set({ before: null }).where(eq(routineChanges.routineId, id));
  }

  private async listWork(call: ChatWrite, offset: number): Promise<ToolOutcome> {
    const clock = await this.clock(this.db, call);
    const rows = await this.db
      .select({ ...listed, group: { id: groups.id, name: groups.name } })
      .from(routines)
      .leftJoin(groupMembers, writesThere)
      .leftJoin(groups, eq(groups.id, groupMembers.groupId))
      .where(and(mine(call), eq(routines.kind, 'work')))
      .orderBy(routines.id);
    const starts = new Map((await atPlaces(this.db, call)).map((one) => [one.id, one]));
    const visible = rows.filter((row) => !sensitive(row)).slice(offset);
    let budget = Math.min(3200, call.listBudget?.() ?? 3200);
    const tasks = [];
    for (const row of visible) {
      const { schedule, ...plan } = planOf(row, clock);
      const preview = row.message.length > 300 || (row.name?.length ?? 0) > 100;
      const start = starts.get(row.id);
      const item = {
        ...plan,
        ...(start && { starts: placeWords(start), paused: !start.enabled && !start.done, done: start.done }),
        ...(row.group && { writesIn: groupChat(row.group) }),
        id: row.id,
        name: row.name?.slice(0, 100),
        message: row.message.slice(0, 300),
        ...(preview && { preview }),
        schedule: schedule && {
          date: schedule.date,
          time: schedule.time,
          repeat: schedule.repeat,
          next: schedule.next.map((t) => localMinute(new Date(t), clock.timeZone)),
        },
      };
      budget -= Buffer.byteLength(JSON.stringify(item)) + 1;
      if (budget < 0 && tasks.length) break;
      tasks.push(item);
    }
    return {
      status: 'done',
      summary: 'Checked assistant tasks',
      output: {
        timeZone: clock.timeZone,
        tasks,
        ...(tasks.length < visible.length && { nextOffset: offset + tasks.length }),
      },
    };
  }

  // The saved place that a command names, with when to start.
  private async startOf(db: Pick<Db, 'select'>, { userId }: RoutineOwner, input: RoutineCommand) {
    if (input.date || input.time || input.minutes || input.repeat || input.webhook || input.page || input.tool)
      throw new BadRequestException(untranslated('Choose a place or a time, not both.'));
    if (!input.event) throw new BadRequestException(untranslated('Give event: arrive or leave.'));
    const [place] = await db
      .select({ id: places.id, name: places.name })
      .from(places)
      .where(and(eq(places.userId, userId), sql`lower(${places.name}) = lower(${input.place?.trim() ?? ''})`));
    if (!place)
      throw new BadRequestException(
        untranslated('No saved place has that name. Use places_list, or place_save to save it first.'),
      );
    return { ...place, event: input.event, once: input.once ?? false };
  }

  // The page that a command names, or the task's own with what the command changes; undefined when it is about none.
  private async pageOf(call: ChatWrite, before: PageWatch | null, input: RoutineCommand) {
    if (!input.page && input.says === undefined && !(input.checkEvery && before)) return;
    if (input.date || input.time || input.minutes || input.repeat || input.webhook)
      throw new BadRequestException(untranslated('Choose a page or a time, not both.'));
    if (!input.page && !before)
      throw new BadRequestException(untranslated('Give page: the address of the page to watch.'));
    const watch = parseBody(PageWatchSchema, {
      url: input.page ?? before?.url,
      phrase: input.says ?? before?.phrase,
      every: input.checkEvery ?? before?.every,
    });
    if (watch.url === before?.url) return watch;
    const url = call.allowedPage ? await call.allowedPage(watch.url) : watch.url;
    if (!url)
      throw new BadRequestException(
        untranslated(
          'Only a page whose address the person wrote in this chat or a search returned can be watched. Ask the person for the full address.',
        ),
      );
    return { ...watch, url };
  }

  // The check of a plugin that a command makes, tried once; or the task's own with another interval.
  private async checkOf(call: ChatWrite, before: PluginCheck | null, input: RoutineCommand) {
    const other = input.date || input.time || input.minutes || input.repeat || input.webhook || input.page;
    if (
      (input.delivery === 'push' && input.checkEvery) ||
      (!input.pluginEvent && (input.delivery || (before?.delivery === 'push' && input.checkEvery)))
    )
      throw new BadRequestException(untranslated('Choose an event and one delivery mode.'));
    if (input.pluginEvent || input.accountId) {
      if (other || input.tool || !input.accountId || !input.pluginEvent)
        throw new BadRequestException(untranslated('Choose one event and one assigned account.'));
      return this.checks.event(
        call,
        input.accountId,
        input.pluginEvent,
        input.input ?? {},
        input.checkEvery ?? PAGE_CHECK.usual,
        call.signal,
        input.delivery,
      );
    }
    if (!input.tool) return before && input.checkEvery && !other ? { ...before, every: input.checkEvery } : undefined;
    if (other) throw new BadRequestException(untranslated('Choose a tool of a plugin or another start, not both.'));
    const check = await this.checks.resolve(call.pluginTool?.(input.tool), input.tool, input.input ?? {});
    try {
      const { items, parts, program } = await this.checks.items(call, check, false, call.signal);
      const every = input.checkEvery ?? before?.every ?? (program ? PROGRAM_EVERY : PAGE_CHECK.usual);
      return { ...check, every, ...(parts && { parts }), found: items.length };
    } catch (error) {
      if (error instanceof CheckProblem) throw new BadRequestException(error.said);
      throw error;
    }
  }

  private async propose(call: ChatWrite, input: RoutineCommand): Promise<ToolOutcome> {
    if (input.place && (input.pluginEvent || input.accountId))
      throw new BadRequestException(untranslated('Choose one start for the task.'));
    const clock = await this.clock(this.db, call);
    if (input.id && (input.place || (await atPlaces(this.db, call, input.id)).length))
      throw new BadRequestException(
        untranslated('The person edits a task that starts at a place on the Routines page.'),
      );
    const start = input.place ? await this.startOf(this.db, call, input) : null;
    const [row] = input.id
      ? await this.db
          .select()
          .from(routines)
          .where(and(mine(call), eq(routines.kind, 'work'), timed, eq(routines.id, input.id)))
      : [];
    if (input.id && (!row || sensitive(row))) throw missing();
    const previous = row ? timing(row) : null;
    const tried = start ? undefined : await this.checkOf(call, row?.pluginCheck ?? null, input);
    const watch = start || tried ? undefined : await this.pageOf(call, row?.watch ?? null, input);
    // Shown on the card. What is there when the person saves is the starting point.
    const look = watch && watch.url !== row?.watch?.url ? await this.look(watch) : null;
    const manual =
      start ||
      tried ||
      watch ||
      input.webhook ||
      (row && !previous && !input.date && !input.time && !input.minutes && !input.repeat);
    const draft = parseBody(WorkInputSchema, {
      kind: 'work',
      name: fullField(input.name, row?.name, 100),
      message: fullField(input.message, row?.message, 300),
      onlyWhenNeeded: input.onlyWhenNeeded ?? (input.endAfterReport ? true : undefined),
      endAfterReport: input.endAfterReport,
      webhook: input.webhook,
      watch,
      schedule: manual ? null : chatTime(input, previous, call.sentAt, clock.timeZone),
    });
    if (start && draft.endAfterReport)
      throw new BadRequestException(untranslated('Use once instead of endAfterReport with a place.'));
    const after = {
      ...planOf(workValues(row ?? null, draft, clock, tried && checkIn(tried)), clock),
      ...(start && { place: start }),
      ...(tried && { check: tried }),
      ...(watch && look && { watch: { ...watch, title: look.title, ...(watch.phrase && { says: look.says }) } }),
    };
    if (after.done) throw new BadRequestException(untranslated('This task has ended. Choose a new date or schedule.'));
    const proposal: RoutineProposal = {
      id: randomUUID(),
      assistantId: call.assistantId,
      timeZone: clock.timeZone,
      after,
      ...(row && { before: { ...planOf(row, clock), id: row.id, version: row.occurrenceId } }),
      ...(row?.model ? { model: row.model as ModelRef } : {}),
    };
    const summary = `Proposed assistant task: ${JSON.stringify((after.name || after.message).slice(0, 100))}. Not saved.`;
    return { status: 'done', summary, output: { result: summary }, proposal };
  }

  // The card of a task that an assistant proposes by itself, after it looked back at its chat: as from a reply, with a
  // time and a repeat only.
  async proposalFor(
    owner: RoutineOwner,
    input: Pick<RoutineCommand, 'name' | 'message' | 'time' | 'repeat'>,
  ): Promise<RoutineProposal> {
    const call = {
      ...owner,
      groupId: null,
      replyId: '',
      workflowId: '',
      step: 0,
      callId: '',
      sentAt: new Date(),
      signal: new AbortController().signal,
    };
    const { proposal } = await this.propose(call, { ...input, action: 'propose' });
    if (!proposal) throw missing();
    return proposal;
  }

  // The tasks of an assistant, for its look back: what each does and when.
  async tasksOf(owner: RoutineOwner): Promise<{ name: string; message: string }[]> {
    const rows = await this.db
      .select({ name: routines.name, message: routines.message })
      .from(routines)
      .where(and(mine(owner), eq(routines.done, false)));
    return rows.filter((row) => !sensitive(row)).map((row) => ({ name: row.name ?? '', message: row.message }));
  }

  // A proposal lives on the reply. The person confirms its ID; no task data comes from the client.
  async decide(
    owner: RoutineOwner,
    replyId: string,
    proposalId: string,
    decision: 'save' | 'approveEvent' | 'dismiss',
  ) {
    let baseline: EventBaseline | undefined;
    if (decision === 'approveEvent') {
      // No network access while holding the chat or routine lock. Recheck the
      // exact proposal and assignment in the transaction below.
      const [reply] = await this.db
        .select({ tools: messages.tools })
        .from(messages)
        .innerJoin(chats, eq(chats.id, messages.chatId))
        .where(
          and(
            eq(messages.id, replyId),
            eq(messages.role, 'assistant'),
            eq(messages.status, 'complete'),
            eq(chats.userId, owner.userId),
            eq(writerId, owner.assistantId),
          ),
        );
      const proposal = (reply?.tools as ToolCall[] | undefined)?.find((t) => t.proposal?.id === proposalId)?.proposal;
      const check = proposal?.after.check;
      if (!check?.delivery || proposal?.decision || proposal?.assistantId !== owner.assistantId) throw stale();
      if (!sameCheck(check, proposal.before?.check)) baseline = await this.baseline(owner, check);
    }
    const event = await this.db.transaction(async (tx) => {
      await this.lock(tx, owner);
      const [reply] = await tx
        .select({ chat: chats, tools: messages.tools, routine: messages.routine })
        .from(messages)
        .innerJoin(chats, eq(chats.id, messages.chatId))
        .where(
          and(
            eq(messages.id, replyId),
            eq(messages.status, 'complete'),
            eq(messages.role, 'assistant'),
            eq(chats.userId, owner.userId),
            eq(writerId, owner.assistantId),
          ),
        );
      const card = (reply?.tools as ToolCall[] | undefined)?.find((t) => t.proposal?.id === proposalId)?.proposal;
      if (!reply || !card || card.assistantId !== owner.assistantId) throw missing();
      if (card.decision) throw new ConflictException('routines.proposalAnswered');
      const { before, after } = card;
      const { chat } = reply;
      // Proposed unasked, it may be read days later: its repeat then starts at its next time, whatever the card showed.
      const unasked = (reply.routine as RoutineMessage | null)?.kind === 'review' && Boolean(after.schedule?.repeat);
      // Lock work before chat, in the same order as delivery. New messages supersede older cards; in a group, not those of
      // the other members, which answer the same message.
      const row = before && decision !== 'dismiss' ? await this.idle(tx, owner, before.id) : null;
      await tx.select({ id: chats.id }).from(chats).where(eq(chats.id, chat.id)).for('update');
      const [latest] = await tx
        .select()
        .from(messages)
        .where(
          and(
            eq(messages.chatId, chat.id),
            // The message of a look back, which came by itself, holds its card until the next message.
            unasked ? or(isNull(messages.routine), eq(messages.id, replyId)) : isNull(messages.routine),
            chat.groupId ? or(eq(messages.role, 'user'), eq(messages.assistantId, owner.assistantId)) : undefined,
          ),
        )
        .orderBy(desc(messages.seq))
        .limit(1)
        .for('update');
      if (!latest || latest.id !== replyId || latest.status !== 'complete' || latest.continuable) throw stale();
      const tools = latest.tools as ToolCall[];
      const action = tools.find((t) => t.proposal?.id === proposalId);
      if (action?.status !== 'done' || action.proposal?.decision) throw stale();
      if (decision !== 'dismiss') {
        if (!!after.check?.delivery !== (decision === 'approveEvent')) throw stale();
        if (after.check?.delivery && !(await assigned(tx, owner, after.check))) throw stale();
        const clock = await this.clock(tx, owner, true);
        const first = after.schedule?.next[0];
        if (
          (row && (row.done !== before?.done || row.occurrenceId !== before.version)) ||
          card.timeZone !== clock.timeZone ||
          (row?.enabled && row.date && row.time && dueInstant(row.date, row.time, clock.timeZone) <= clock.now) ||
          (!unasked && first && Date.parse(first) <= clock.now.getTime())
        )
          throw new ConflictException('routines.taskChanged');
        const { schedule, name, message, onlyWhenNeeded, endAfterReport, webhook, watch, check, place } = after;
        const saved = place
          ? await this.atPlace(
              tx,
              owner,
              null,
              parseBody(PlaceRoutineInputSchema, {
                kind: 'work',
                name,
                message,
                placeId: place.id,
                event: place.event,
                once: place.once,
                onlyWhenNeeded,
              }),
              chat.groupId,
            )
          : await this.work(
              tx,
              owner,
              row,
              {
                kind: 'work',
                name,
                message,
                onlyWhenNeeded,
                endAfterReport,
                webhook,
                watch: watch ? { url: watch.url, phrase: watch.phrase, every: watch.every } : null,
                ...(!check && { check: null }),
                version: before?.version,
                schedule: schedule && {
                  date: schedule.date,
                  time: schedule.time,
                  repeat: schedule.repeat,
                  expectedNext: unasked ? undefined : first,
                },
              },
              clock,
              check && checkIn(check),
              chat.groupId,
              baseline,
            );
        action.proposal = { ...card, decision: 'saved', routineId: saved.id };
        action.summary = `Saved assistant task ${JSON.stringify((name || message).slice(0, 100))} (id ${saved.id}).`;
      } else {
        action.proposal = { ...card, decision: 'dismissed' };
        action.summary = 'Assistant task proposal dismissed. Nothing was saved.';
      }
      const [updated] = await tx.update(messages).set({ tools }).where(eq(messages.id, replyId)).returning();
      if (!updated) throw missing();
      return messageEvent(chat, messageView(updated));
    });
    this.events.publish(owner.userId, event);
  }

  async fromChat(call: ChatWrite, input: RoutineCommand): Promise<ToolOutcome> {
    if (input.action === 'list_events') {
      const { accounts, events } = await this.checks.events(call, input.accountId, call.signal);
      return {
        status: 'done',
        summary: 'Checked plugin events',
        output: events
          ? { events: events.map(({ name, inputSchema, delivery }) => ({ name, inputSchema, delivery })) }
          : { accounts },
      };
    }
    if (input.action === 'list_work') return this.listWork(call, input.offset ?? 0);
    if (input.action === 'propose') return this.propose(call, input);
    if (input.onlyWhenNeeded || input.endAfterReport || input.webhook || input.page || input.tool)
      throw new BadRequestException(untranslated('Use propose for assistant work.'));
    if (input.action === 'list') {
      const { timeZone, routines: rows } = await this.reminders(call, await this.clock(this.db, call));
      const offset = input.offset ?? 0;
      const starting = (await atPlaces(this.db, call)).filter((row) => row.kind === 'reminder' && !sensitive(row));
      const all = rows.filter((row) => !sensitive(row));
      const visible = all.slice(offset);
      const reminders: object[] = [];
      let budget = Math.min(3200, call.listBudget?.() ?? 3200);
      for (const { occurrenceId: _, openWorkId, openWorkTitle: _title, group, ...row } of visible) {
        const preview = (row.name?.length ?? 0) > 100 || row.message.length > 300;
        const item = {
          ...row,
          ...(openWorkId && { item: shortId(openWorkId) }),
          ...(group && { writesIn: groupChat(group) }),
          name: row.name?.slice(0, 100),
          message: row.message.slice(0, 300),
          ...(row.repeat &&
            row.start && {
              schedule: pattern(row.repeat, row.start.time),
              next: row.next?.map((at) => localMinute(new Date(at), timeZone)),
            }),
          ...(preview && { preview }),
        };
        budget -= Buffer.byteLength(JSON.stringify(item)) + 1;
        if (budget < 0 && reminders.length) break;
        reminders.push(item);
      }
      // After the last one with a time, those that start at a place: few and short.
      for (const row of reminders.length === visible.length ? starting.slice(Math.max(0, offset - all.length)) : []) {
        const { id, enabled, done } = row;
        const item = {
          id,
          name: row.name?.slice(0, 100),
          message: row.message.slice(0, 300),
          starts: placeWords(row),
          ...(row.group && { writesIn: groupChat(row.group) }),
          enabled,
          done,
        };
        budget -= Buffer.byteLength(JSON.stringify(item)) + 1;
        if (budget < 0 && reminders.length) break;
        reminders.push(item);
      }
      const total = all.length + starting.length;
      return {
        status: 'done',
        summary: 'Checked reminders',
        output: {
          timeZone,
          reminders,
          ...(offset + reminders.length < total && { nextOffset: offset + reminders.length }),
        },
      };
    }
    return this.db.transaction(async (tx) => {
      await this.lock(tx, call);
      const key = { replyId: call.replyId, workflowId: call.workflowId, step: call.step, callId: call.callId };
      const [prior] = await tx
        .select()
        .from(routineChanges)
        .where(
          and(
            eq(routineChanges.replyId, key.replyId),
            eq(routineChanges.workflowId, key.workflowId),
            eq(routineChanges.step, key.step),
            eq(routineChanges.callId, key.callId),
          ),
        );
      if (prior) return reported(prior, call.assistantId);
      const [start] = input.id ? await atPlaces(tx, call, input.id) : [];
      if (start || input.place) return this.placeReminder(tx, call, key, start ?? null, input);
      const clock = await this.clock(tx, call);
      const { timeZone } = clock;
      let before: Reminder | null = input.id ? await this.find(tx, call, input.id) : null;
      const occurrenceId = randomUUID();
      let summary: string;
      // The usual receipt: a new reminder at one time.
      let line: Pick<ToolOutcome, 'summary'> | undefined;
      let due: Parameters<typeof reported>[3];
      let saved: Reminder;
      call.signal.throwIfAborted();
      // The open item that the reminder is for: under the assistant's lock, as open work changes its items.
      const item = input.item?.trim() ? await this.openItem(tx, call, input.item) : undefined;
      // An item has one reminder: save, pause, resume or delete it, done or not, never another by its words.
      if (item && !input.id)
        [before = null] = await tx
          .select(fields)
          .from(routines)
          .where(and(remindersOf(call), eq(routines.openWorkId, item.id)))
          .for('update');
      if (input.action === 'save') {
        if (!item && !input.id) {
          // By its words, only one that writes in this chat.
          const here = call.groupId ? eq(routines.groupId, call.groupId) : isNull(routines.groupId);
          const rows = await tx
            .select(fields)
            .from(routines)
            .where(and(remindersOf(call), here))
            .for('update');
          const matches = rows.filter(
            (row) =>
              !row.done &&
              (input.name && row.name
                ? match(row.name) === match(input.name)
                : input.message && match(row.message) === match(input.message)),
          );
          if (matches.length > 1)
            throw new BadRequestException(untranslated('Several reminders match. Ask which one and use its ID.'));
          before = matches[0] ?? null;
        }
        const draft = parseBody(ReminderInputSchema, {
          name: input.name ?? before?.name,
          message: input.message ?? before?.message ?? item?.title,
          ...chatTime(input, before, call.sentAt, timeZone),
        });
        if (sensitive(draft)) throw new BadRequestException(untranslated('Keep passwords and codes out of reminders.'));
        saved = await this.apply(tx, call, before, draft, clock, occurrenceId, item?.id, call.groupId);
        const same = saved.occurrenceId !== occurrenceId;
        // The item's own reminder, changed: say so, so that the model does not report a second one.
        const changed = item && before?.openWorkId === item.id && !same;
        summary = changed
          ? `Reminder for this item changed${saved.enabled ? '' : ' (paused)'}: ${whenSaved(saved, clock)}`
          : `Reminder ${same ? 'already ' : ''}${saved.enabled ? 'set' : 'paused'}${saved.repeat ? ' · ' : ' for '}${whenSaved(saved, clock)}`;
        if (item) summary += ` · for open work: ${JSON.stringify(item.title)}`;
        if (!same && saved.enabled && !saved.repeat) {
          if (!item) line = toolLine('toolLines.reminderSet', { when: whenSaved(saved, clock) });
          if (saved.date && saved.time)
            due = {
              at: dueInstant(saved.date, saved.time, clock.timeZone).toISOString(),
              timeZone: clock.timeZone,
              ...(item && { item: item.title }),
              ...(changed && { changed: true }),
            };
        }
        if (same) {
          return { status: 'done' as const, summary, output: { id: saved.id, result: summary } };
        }
      } else {
        if (!before)
          throw new BadRequestException(
            untranslated(item ? 'This item has no reminder.' : 'List reminders first and provide the reminder ID.'),
          );
        if (input.action === 'delete') {
          await this.erase(tx, call, before.id);
          saved = before;
          summary = 'Deleted reminder';
        } else {
          const enabled = input.action === 'resume';
          if (before.enabled === enabled) {
            const same = `Reminder already ${before.done ? 'finished' : enabled ? 'on' : 'paused'}`;
            return { status: 'done' as const, summary: same, output: { id: before.id, result: same } };
          }
          saved = await this.apply(tx, call, before, { enabled }, clock, occurrenceId);
          summary = saved.enabled ? `Resumed reminder · ${whenSaved(saved, clock)}` : 'Paused reminder';
        }
      }
      call.signal.throwIfAborted();
      const deleted = input.action === 'delete';
      const [receipt] = await tx
        .insert(routineChanges)
        .values({
          ...key,
          routineId: saved.id,
          occurrenceId: deleted ? null : occurrenceId,
          before: deleted ? null : before,
          summary,
        })
        .returning();
      if (!receipt) throw missing();
      return reported(receipt, call.assistantId, line, due);
    });
  }

  // A reminder that starts at a place, written from the chat. Its receipt offers no Undo.
  private async placeReminder(
    tx: Tx,
    call: ChatWrite,
    key: Pick<typeof routineChanges.$inferInsert, 'replyId' | 'workflowId' | 'step' | 'callId'>,
    before: PlaceRoutine | null,
    input: RoutineCommand,
  ): Promise<ToolOutcome> {
    if (before?.kind === 'work') throw missing();
    if (input.item)
      throw new BadRequestException(
        untranslated(
          'A reminder at a place cannot be linked to an open item. Save it again now with the same place and without item.',
        ),
      );
    if (input.id && !before)
      throw new BadRequestException(
        untranslated(
          'A reminder with a time cannot move to a place. Save a new one without an ID, then delete the old one.',
        ),
      );
    call.signal.throwIfAborted();
    let saved = before;
    if (input.action === 'delete') {
      if (!before) throw missing();
      await this.erase(tx, call, before.id);
    } else if (input.action !== 'save') {
      if (!before) throw missing();
      saved = await this.atPlace(tx, call, before.id, { enabled: input.action === 'resume' });
    } else {
      const start = input.place
        ? await this.startOf(tx, call, {
            ...input,
            event: input.event ?? before?.event,
            once: input.once ?? before?.once,
          })
        : before?.place && { ...before.place, event: input.event ?? before.event, once: input.once ?? before.once };
      if (!start || input.date || input.time || input.minutes || input.repeat)
        throw new BadRequestException(
          untranslated('Give a place for this reminder, or delete it and save one with a time.'),
        );
      saved = await this.atPlace(
        tx,
        call,
        before?.id ?? null,
        parseBody(PlaceRoutineInputSchema, {
          kind: 'reminder',
          name: fullField(input.name, before?.name, 100),
          message: fullField(input.message, before?.message, 300),
          placeId: start.id,
          event: start.event,
          once: start.once,
        }),
        call.groupId,
      );
    }
    if (!saved) throw missing();
    const did = { delete: 'Deleted reminder', pause: 'Paused reminder', resume: 'Resumed reminder' };
    const summary = `${input.action in did ? did[input.action as keyof typeof did] : 'Reminder set'} · ${placeWords(saved)}`;
    const [receipt] = await tx
      .insert(routineChanges)
      .values({ ...key, routineId: saved.id, summary })
      .returning();
    if (!receipt) throw missing();
    return reported(receipt, call.assistantId);
  }

  async undo(owner: RoutineOwner, receiptId: string) {
    return this.db.transaction(async (tx) => {
      await this.lock(tx, owner);
      const [found] = await tx
        .select({ change: routineChanges })
        .from(routineChanges)
        .innerJoin(messages, eq(messages.id, routineChanges.replyId))
        .innerJoin(chats, eq(chats.id, messages.chatId))
        .where(and(eq(routineChanges.id, receiptId), eq(chats.userId, owner.userId), eq(writerId, owner.assistantId)));
      if (!found) throw missing();
      const { change } = found;
      if (!change.occurrenceId || change.undone) throw stale();
      const target = and(
        mine(owner),
        eq(routines.id, change.routineId),
        eq(routines.occurrenceId, change.occurrenceId),
        eq(routines.done, false),
      );
      const [current] = await tx.select(fields).from(routines).where(target).for('update');
      if (!current) throw stale();
      if (!change.before) await this.erase(tx, owner, current.id);
      else {
        const { id: _, ...previous } = change.before;
        const clock = await this.clock(tx, owner);
        const when = previous.enabled
          ? nextTime(
              previous.start ?? previous,
              previous.repeat,
              previous.repeat ? fromPending(previous, clock) : clock,
            )
          : {};
        await tx
          .update(routines)
          .set({
            ...previous,
            ...when,
            start: previous.start ?? null,
            repeat: previous.repeat ?? null,
            occurrenceId: randomUUID(),
          })
          .where(target);
      }
      await tx.update(routineChanges).set({ undone: true, before: null }).where(eq(routineChanges.id, receiptId));
    });
  }

  // A replay or a late checkpoint can only carry the original receipt. Resolve Undo from the durable record.
  async undone(userId: string, assistantId: string, tools: ToolCall[]) {
    const ids = tools.flatMap((t) => (t.reminder?.receiptId ? [t.reminder.receiptId] : []));
    if (!ids.length) return new Set<string>();
    const rows = await this.db
      .select({ id: routineChanges.id })
      .from(routineChanges)
      .innerJoin(messages, eq(messages.id, routineChanges.replyId))
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(
        and(
          eq(chats.userId, userId),
          eq(writerId, assistantId),
          inArray(routineChanges.id, ids),
          eq(routineChanges.undone, true),
        ),
      );
    return new Set(rows.map((row) => row.id));
  }
}
