import { problem } from '@app/text';
import { z } from 'zod';
import { MESSAGE_MAX } from './chat';
import { type ModelRef, ModelRefSchema } from './models';
import type { PlaceEvent } from './places';
import type { UsageTotals } from './usage';

export const ROUTINE_LIMIT = 50;

const days = z
  .array(z.number().int().min(0).max(6))
  .min(1, problem('validation.chooseDay'))
  .max(7)
  .refine((values) => new Set(values).size === values.length, problem('validation.dayTwice'));
const minute = z.iso.time({ precision: -1 });
export const RepeatSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('daily') }),
    z.strictObject({ kind: z.literal('weekdays') }),
    z.strictObject({ kind: z.literal('weekly'), days }),
    z.strictObject({ kind: z.literal('monthly'), day: z.number().int().min(1).max(31) }),
    z.strictObject({
      kind: z.literal('interval'),
      every: z.number().int().positive(),
      unit: z.enum(['minutes', 'hours', 'days']),
      days: days.optional(),
      until: minute.optional(),
    }),
  ])
  .refine((r) => r.kind !== 'interval' || r.unit !== 'minutes' || r.every >= 5, problem('validation.runsApart'))
  .refine(
    (r) => r.kind !== 'interval' || (!r.until && !r.days) || (r.until && r.days && r.unit !== 'days'),
    problem('validation.windowIncomplete'),
  );
export type Repeat = z.output<typeof RepeatSchema>;
// An idea for a routine of an assistant, which fills in the Add form. `work`: a task; else a reminder.
export type RoutineIdea = {
  work: boolean;
  name: string;
  message: string;
  time: string;
  repeat: Exclude<Repeat, { kind: 'interval' }>;
};
export type LocalMinute = { date: string; time: string };

// A local date and minute in the assistant's space. The browser never supplies an offset or an owner.
const schedule = { date: z.iso.date(), time: minute, repeat: RepeatSchema.nullish(), version: z.uuid().optional() };
const validWindow = ({ time, repeat }: { time: string; repeat?: Repeat | null }) =>
  repeat?.kind !== 'interval' || !repeat.until || repeat.until > time;
const windowError = problem('validation.laterEnd');
export const RoutinePreviewSchema = z.object(schedule).refine(validWindow, windowError);
// A task that starts when a web page changes, instead of on a schedule: the page, the words it must start to say (null
// for any change) and the minutes between two checks.
export const PAGE_CHECK = { least: 5, most: 1440, usual: 15 };
const everyMinutes = z.number().int().min(PAGE_CHECK.least).max(PAGE_CHECK.most);
const pageAddress = (value: string) => {
  const url = URL.canParse(value) ? new URL(value) : null;
  return !!url && /^https?:$/.test(url.protocol) && url.hostname.includes('.') && !url.username && !url.password;
};
export const PageWatchSchema = z.strictObject({
  url: z
    .string()
    .trim()
    .max(2000)
    .transform((value) => (/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`))
    .refine(pageAddress, problem('validation.publicPage'))
    // As a browser writes it, so that one page has one spelling. What follows # stays in the browser.
    .transform((value) => {
      const url = new URL(value);
      url.hash = '';
      return url.href;
    }),
  phrase: z
    .string()
    .trim()
    .max(200)
    .nullish()
    .transform((value) => value || null),
  every: everyMinutes.default(PAGE_CHECK.usual),
});
export type PageWatch = z.output<typeof PageWatchSchema>;
// A task that checks a plugin: the approved list tool or event definition (`hash`),
// its arguments and the minutes between checks. Made in chat only.
type CheckedAccount = {
  pluginId: string;
  plugin: string;
  accountId: string;
  account: string | null;
  hash: string;
  input: Record<string, unknown>;
  every: number;
};
export type PluginEventCheck = CheckedAccount & {
  delivery: 'poll' | 'push';
  event: string;
  tool?: never;
  parts?: never;
};
// Pin credentials and scoped settings only for operations that consume them.
export type PluginToolRelease = {
  image: string;
  credentialRevision?: number;
  configuration?: { assistant: string; tool: string; version: string };
};
export type PluginListCheck = CheckedAccount & {
  tool: string;
  release?: PluginToolRelease;
  delivery?: never;
  event?: never;
  // The tool gives a part of its answer for each item, as the trial in the chat showed.
  parts?: boolean;
};
export type PluginCheck = PluginListCheck | PluginEventCheck;
// What the last check found: the first look only records how things are. `says`: whether a page had the words.
export type PageCheck = { at: string; found: 'first' | 'same' | 'changed' | 'failed'; says: boolean; gapAt?: string };
const name = z
  .string()
  .trim()
  .nullish()
  .transform((value) => value || null);
export const ReminderInputSchema = z
  .object({
    kind: z.literal('reminder').optional(),
    name,
    message: z
      .string()
      .max(MESSAGE_MAX)
      .refine((value) => value.trim().length > 0, problem('validation.writeReminder')),
    ...schedule,
    // A preview is advisory until the write compares the first occurrence under lock.
    expectedNext: z.iso.datetime().optional(),
  })
  .refine(validWindow, windowError);
export const WorkInputSchema = z
  .strictObject({
    kind: z.literal('work'),
    name,
    message: z.string().trim().min(1, problem('validation.writeInstructions')).max(MESSAGE_MAX),
    // A missing schedule preserves the current one on edit. Explicit null switches to manual only.
    schedule: z
      .strictObject({ ...schedule, expectedNext: z.iso.datetime().optional() })
      .refine(validWindow, windowError)
      .nullish(),
    onlyWhenNeeded: z.boolean().optional(),
    endAfterReport: z.boolean().optional(),
    // Started by requests to its own address instead of a schedule.
    webhook: z.boolean().optional(),
    // Started when a web page changes; left out keeps the task's.
    watch: PageWatchSchema.nullish(),
    // With a plugin's check, how often it is made; null ends it, left out keeps it. The check itself is made in chat.
    check: z.strictObject({ every: everyMinutes }).nullish(),
    // The model for the whole run; null is the assistant's model, left out keeps the task's. Set in the form only.
    model: ModelRefSchema.nullable().optional(),
    // Each run gets a read-only copy of the assistant's open work; left out keeps the task's. Set in the form only.
    openWork: z.boolean().optional(),
    // With `webhook`, `watch` or a plugin's check: its runs may use the assistant's computer; left out keeps the task's. Set in the form only.
    computer: z.boolean().optional(),
    // The same for reading the files in Files.
    files: z.boolean().optional(),
    version: z.uuid().optional(),
  })
  .refine((work) => !work.webhook || !work.schedule, problem('validation.scheduleOrAddress'))
  .refine((work) => !work.watch || (!work.webhook && !work.schedule), problem('validation.pageOrOther'));
export const RoutineInputSchema = z.discriminatedUnion('kind', [ReminderInputSchema, WorkInputSchema]);
export const RoutineSwitchSchema = z.object({ enabled: z.boolean() });
export const RoutineDecisionSchema = z.strictObject({ decision: z.enum(['save', 'approveEvent', 'dismiss']) });

export type RoutineInput = z.input<typeof RoutineInputSchema>;
export type WorkDraft = z.output<typeof WorkInputSchema>;
export const ROUTINE_FAILURES = [
  'auth',
  'model',
  'offline',
  'limit',
  'size',
  'sensitive',
  'check',
  'provider',
  'interrupted',
  // The saved place of an arrive or leave routine was deleted.
  'place_deleted',
  // The checks of a watched page: it did not answer, it no longer exists, or it cannot be read.
  'page_down',
  'page_gone',
  'page_unreadable',
  // The checks of a plugin's tool: it did not answer, it needs a sign-in, it is gone or changed, or it gives no list.
  'tool_down',
  'tool_sign_in',
  'tool_gone',
  'tool_identity',
  'tool_unreadable',
] as const;
export type RoutineFailure = (typeof ROUTINE_FAILURES)[number];
export const isPageFailure = (reason: RoutineFailure) => reason.startsWith('page_');
export const isToolFailure = (reason: RoutineFailure) => reason.startsWith('tool_');
export type AssistantWork = Pick<WorkDraft, 'kind' | 'message' | 'name'> & {
  id: string;
  occurrenceId: string;
  // The group where it was asked for, and writes.
  group?: { id: string; name: string };
  schedule: RoutineSchedule | null;
  onlyWhenNeeded: boolean;
  endAfterReport: boolean;
  running: string | null;
  // Its run waits for the person's answer on a card in the chat.
  asks?: true;
  retryAt: string | null;
  // While a run waits for the AI service: what went wrong on its last try.
  waitingFor: RoutineFailure | null;
  failures: number;
  failure: RoutineFailure | null;
  autoPaused: boolean;
  lastStatus: RoutineRun['status'] | null;
  // When the latest run ended, or started if it has not ended.
  lastRunAt: string | null;
  // Its own model, or null for the assistant's; `modelMissing` when no connection offers it any more.
  model: ModelRef | null;
  modelMissing: boolean;
  // Its runs read the assistant's open work.
  openWork: boolean;
  // Whether runs that a request, a page or a plugin starts may use the assistant's computer.
  computer: boolean;
  // Whether those runs may read the files in Files; others always may.
  files: boolean;
  // Started by requests to its address; `enabled` says whether it accepts them.
  webhook: boolean;
  // Started when this page changes; `enabled` says whether Yana checks it.
  watch: PageWatch | null;
  // Started when this check of a plugin finds something new, in the same way.
  check: PluginCheck | null;
  lastCheck: PageCheck | null;
  enabled: boolean;
  hasKey: boolean;
  // Signing secrets: one Yana made for GitHub, one pasted from a Standard Webhooks sender.
  hasGithub: boolean;
  hasStandard: boolean;
  // Requests refused by the hourly limit since one was last accepted.
  refused: number;
  refusedAt: string | null;
  // Requests, or new items of a plugin, that did not match the filter since it was last saved.
  ignored: number;
  ignoredAt: string | null;
  filtered: boolean;
};
// A reminder or a task that starts when the person's phone arrives at or leaves a saved place. `place`: null once the
// place was deleted, until the person chooses another.
export type PlaceRoutine = Pick<
  AssistantWork,
  'id' | 'group' | 'message' | 'onlyWhenNeeded' | 'running' | 'asks' | 'failure' | 'autoPaused' | 'enabled'
> & {
  kind: 'reminder' | 'work';
  name: string | null;
  place: { id: string; name: string } | null;
  event: PlaceEvent;
  once: boolean;
  // A once routine that has started.
  done: boolean;
};
// Where other services send requests, as this server is reached now.
export type RoutineHook = {
  url: string;
  reach: 'cloud' | 'custom' | 'local';
  hasKey: boolean;
  hasGithub: boolean;
  hasStandard: boolean;
  filter: HookFilter | null;
};
// GitHub events that may start a task, in the order the filter offers them.
export const GITHUB_FILTER_EVENTS = [
  'push',
  'pull_request',
  'pull_request_review',
  'pull_request_review_comment',
  'issues',
  'issue_comment',
  'release',
  'workflow_run',
  'check_run',
  'check_suite',
  'deployment',
  'deployment_status',
  'create',
  'delete',
  'star',
  'fork',
  'discussion',
  'discussion_comment',
] as const;
export const HOOK_FILTER_WORDS = 20;
export const HOOK_FILTER_FIELDS = 10;
const filterText = z.string().trim().min(1).max(200);
// A dotted path into a JSON body, such as `data.object.status` or `labels.0.name`.
export const HOOK_FIELD_PATH = /^[^.\s]+(?:\.[^.\s]+){0,9}$/;
// Only start when: every part that is set must match. Empty parts are left out.
export const HookFilterSchema = z.strictObject({
  words: z.array(filterText).max(HOOK_FILTER_WORDS).default([]),
  fields: z
    .array(
      z.strictObject({
        path: z.string().trim().max(200).regex(HOOK_FIELD_PATH, problem('validation.fieldPath')),
        values: z.array(filterText).min(1).max(20),
      }),
    )
    .max(HOOK_FILTER_FIELDS)
    .default([]),
  events: z.array(z.enum(GITHUB_FILTER_EVENTS)).max(GITHUB_FILTER_EVENTS.length).default([]),
});
export type HookFilter = z.output<typeof HookFilterSchema>;
export const HookFilterInputSchema = z.strictObject({ filter: HookFilterSchema.nullable() });
// Activity: your runs across a space's assistants, newest first.
export const ACTIVITY_STATUSES = ['all', 'failed', 'active', 'reported', 'quiet', 'other'] as const;
export const ACTIVITY_DAYS = [1, 7, 30] as const;
export const ACTIVITY_PAGE = 50;
export const ActivityQuerySchema = z.object({
  status: z.enum(ACTIVITY_STATUSES).default('all'),
  days: z.coerce
    .number()
    .refine((days) => (ACTIVITY_DAYS as readonly number[]).includes(days))
    .default(7),
  q: z.string().trim().max(200).default(''),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});
export type ActivityQuery = z.input<typeof ActivityQuerySchema>;
export type ActivityRun = RoutineRun & {
  routineId: string;
  kind: 'reminder' | 'work';
  name: string | null;
  // The start of the message, for a routine without a name.
  message: string;
  assistantId: string;
  assistantName: string;
};
export type ActivityPage = { runs: ActivityRun[]; more: boolean };
export const HOOK_MAX_BYTES = 64 * 1024;
// Requests signed by GitHub may be larger; the run sees a shorter copy.
export const HOOK_GITHUB_MAX_BYTES = 1024 * 1024;
const PASTE_WHSEC = problem('validation.signingSecret');
// A Standard Webhooks secret as senders give it: `whsec_` and base64 of 24 to 64 bytes.
export const HookStandardSchema = z.strictObject({
  secret: z
    .string()
    .trim()
    .regex(/^whsec_(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/, PASTE_WHSEC)
    .refine((value) => {
      const bytes = Math.floor(((value.length - 6) * 3) / 4) - (value.match(/=/g)?.length ?? 0);
      return bytes >= 24 && bytes <= 64;
    }, PASTE_WHSEC),
});
// Replacing a key is an explicit choice: a second Create never swaps a key in use.
export const HookKeySchema = z.strictObject({ replace: z.boolean().default(false) });
export const HOOK_RUNS_PER_HOUR = 12;
// The owner reviews these exact values. Only the decision is sent back by the browser.
export type WorkPlan = Pick<AssistantWork, 'name' | 'message' | 'onlyWhenNeeded' | 'endAfterReport'> & {
  // Missing on cards saved before Step 11.
  webhook?: boolean;
  // Starts when a page changes. `title` and `says`: what the look before saving found.
  watch?: PageWatch & { title?: string; says?: boolean };
  // Starts when a plugin has something new. `found`: how many items it gave before saving.
  check?: PluginCheck & { found?: number };
  schedule: (LocalMinute & { repeat: Repeat | null; next: string[] }) | null;
  // Starts at a saved place instead.
  place?: { id: string; name: string; event: PlaceEvent; once: boolean };
  paused: boolean;
  done: boolean;
};
export type RoutineProposal = {
  id: string;
  assistantId: string;
  timeZone: string;
  before?: WorkPlan & { id: string; version: string };
  after: WorkPlan;
  // The task's own model when an edit keeps one. Shown only; saving never takes a model from the card.
  model?: ModelRef;
  decision?: 'saved' | 'dismissed';
  routineId?: string;
};
export type ReminderInput = z.input<typeof ReminderInputSchema>;
export type ReminderDraft = z.output<typeof ReminderInputSchema>;
export type RoutinePreview = { timeZone: string; next: string[] };
export type Reminder = Omit<ReminderDraft, 'version' | 'expectedNext'> & {
  id: string;
  enabled: boolean;
  done: boolean;
  occurrenceId: string;
  start: LocalMinute | null;
  next?: string[];
  // The item of open work that the reminder is for. Missing on receipts saved before open work had reminders.
  openWorkId?: string | null;
  // Its title, in the Routines list only.
  openWorkTitle?: string;
  // The group where it was asked for, and writes. In the Routines list only.
  group?: { id: string; name: string };
};
export type RoutineSchedule = Omit<
  Reminder,
  'id' | 'name' | 'kind' | 'message' | 'openWorkId' | 'openWorkTitle' | 'group'
>;
export type Routine = Reminder | AssistantWork;
export const scheduleOf = (row: Routine) => (row.kind === 'work' ? row.schedule : row);
export const needsAttention = (row: Routine) => row.kind === 'work' && (row.autoPaused || !!row.failure);
export const routineOrder = (a: Routine, b: Routine) => {
  if (needsAttention(a) !== needsAttention(b)) return needsAttention(a) ? -1 : 1;
  const left = scheduleOf(a);
  const right = scheduleOf(b);
  if (!left || !right) return left ? -1 : right ? 1 : (a.name || a.message).localeCompare(b.name || b.message);
  return left.date.localeCompare(right.date) || left.time.localeCompare(right.time) || a.id.localeCompare(b.id);
};
// `paused`: Pause all is on for the assistant.
// `atPlaces`: the routines without a time, which start on arrival at or departure from a saved place.
export type RoutinesView = { timeZone: string; paused: boolean; routines: Routine[]; atPlaces: PlaceRoutine[] };
export const RoutinesPauseSchema = z.object({ paused: z.boolean() });
export type RoutineRun = {
  id: string;
  dueAt: string;
  firedAt: string;
  startedAt?: string;
  finishedAt?: string;
  retryAt: string | null;
  retried: boolean;
  failure: RoutineFailure | null;
  timeZone: string;
  missed: number;
  manual: boolean;
  // Requests to the routine's address that this run handled.
  events: number;
  status: 'running' | 'complete' | 'stopped' | 'failed' | 'quiet' | 'skipped';
  // It waits for the person's answer on a card in the chat.
  asks?: true;
  // Skipped because the phone's report of an arrival or departure came too late.
  late?: boolean;
  usage?: UsageTotals;
};
