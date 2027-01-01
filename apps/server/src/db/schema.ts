import type {
  ConfigurationValues,
  FeatureTip,
  HookFilter,
  Idea,
  IdeaPicture,
  IdeasServerSettings,
  IdeasSettings,
  Language,
  LocalMinute,
  Look,
  ManagedPolicy,
  MessageQuote,
  NotificationKind,
  PackageServer,
  PageCheck,
  PageWatch,
  PayLimit,
  PluginCheck,
  PluginProgram,
  PluginToolRelease,
  Reminder,
  Repeat,
  RoutineFailure,
  RoutineMessage,
  ServerQuestion,
  SkillDraft,
  SkillInput,
  SpeechModel,
  SpeechSelection,
  WatchChoice,
} from '@app/contracts';
import type { TextValues } from '@app/text';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { SavedIdeas } from '../assistants/first-ideas';
import type { SavedRoutineIdeas } from '../assistants/routine-ideas';
import type { ViewCsp } from '../plugins/views';

// Better Auth's tables, with Yana's own fields on the user.

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').default(false).notNull(),
  image: text('image'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at')
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
  twoFactorEnabled: boolean('two_factor_enabled').default(false),
  role: text('role', { enum: ['admin', 'user'] })
    .default('user')
    .notNull(),
  // Better Auth's admin plugin.
  banned: boolean('banned').default(false),
  banReason: text('ban_reason'),
  banExpires: timestamp('ban_expires'),
  timeZone: text('time_zone'),
  // The language of the interface; null until the first use tells it.
  language: text('language').$type<Language>(),
  // The colors of the interface.
  look: text('look').$type<Look>().notNull().default('navy'),
  // Whether Enter sends a message on a computer, or makes a new line.
  enterSends: boolean('enter_sends').notNull().default(true),
  // The person's own photo, kept apart from Better Auth's `image` so that it stays out of every session check.
  photo: text('photo'),
  // About you: what every assistant of the person reads.
  aboutYou: text('about_you').notNull().default(''),
  // The notifications the person turned off; everything else notifies.
  notificationsOff: jsonb('notifications_off').$type<NotificationKind[]>().notNull().default(sql`'[]'::jsonb`),
  // The assistant that gets the notes the person speaks to a phone. Null, or one that is deleted: the main one of their
  // first space.
  quickNotesTo: uuid('quick_notes_to'),
  // In the order chosen in the iPhone app. Deleted routines drop out when the list is read.
  watchButtons: jsonb('watch_buttons').$type<WatchChoice[]>().notNull().default(sql`'[]'::jsonb`),
  // When their assistants ask before they act. Null: the person never chose. Then it is Auto while the server has a
  // model for the safety check, and Ask when it has none (`AiService.approvalMode`).
  approvalMode: text('approval_mode', { enum: ['ask', 'auto', 'never'] }),
  // The outside AI companies that the person lets their messages go to from the phone app (`Me.ai`).
  aiAllowed: jsonb('ai_allowed').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  // The corner cards: the new version whose card this admin closed. For the one that asks to support Yana: when the
  // person closed it and which version was installed then, and whether they used a way to support, which ends it.
  updateCardClosed: text('update_card_closed'),
  supportClosedAt: timestamp('support_closed_at', { withTimezone: true }),
  supportClosedVersion: text('support_closed_version'),
  supported: boolean('supported').notNull().default(false),
  // The security notice that this admin put off, and until when.
  securityLater: jsonb('security_later').$type<{ id: string; until: string }>(),
});

// The corner cards that each person was shown: a feature tip comes once, and two cards never come close together.
export const shownCards = pgTable(
  'shown_cards',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    card: text('card').$type<FeatureTip | 'support'>().notNull(),
    shownAt: timestamp('shown_at', { withTimezone: true }).notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.userId, table.card] })],
);

export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: timestamp('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .$onUpdate(() => new Date())
      .notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    impersonatedBy: text('impersonated_by'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => [index('session_user_id_idx').on(table.userId)],
);

export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at'),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index('account_user_id_idx').on(table.userId)],
);

export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index('verification_identifier_idx').on(table.identifier)],
);

export const twoFactor = pgTable(
  'two_factor',
  {
    id: text('id').primaryKey(),
    secret: text('secret').notNull(),
    backupCodes: text('backup_codes').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    verified: boolean('verified').default(true),
    failedVerificationCount: integer('failed_verification_count').default(0),
    lockedUntil: timestamp('locked_until'),
  },
  (table) => [index('two_factor_secret_idx').on(table.secret), index('two_factor_user_id_idx').on(table.userId)],
);

export const rateLimit = pgTable('rate_limit', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(),
  count: integer('count').notNull(),
  lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
});

// The server's settings: one row, id 1. Each JSON column belongs to one part of the admin's settings.
export const serverSettings = pgTable('server_settings', {
  id: integer('id').primaryKey().default(1),
  name: text('name').notNull(),
  timeZone: text('time_zone').notNull().default('UTC'),
  // Everyone must use two-step sign-in.
  mfaRequired: boolean('mfa_required').notNull().default(false),
  setup: jsonb('setup').notNull().default(sql`'{}'::jsonb`),
  aiDefaults: jsonb('ai_defaults').notNull().default(sql`'{}'::jsonb`),
  memory: jsonb('memory'),
  search: jsonb('search'),
  remote: jsonb('remote'),
  // Assistant effort: the default and highest level, and the numbers changed from Yana's.
  effort: jsonb('effort'),
  // Computer settings: the size of new computers, sleep after idle, browser protection.
  computers: jsonb('computers'),
  // Plugin settings: whether the catalog is off.
  plugins: jsonb('plugins'),
  // Backups: whether they are on, how many to keep, and why the last one failed.
  backups: jsonb('backups'),
  // Updates of Yana: the last check, the newest release, until when the mark in the menus is hidden, and the security
  // notice of Yana Cloud.
  updates: jsonb('updates'),
  // Anonymous analytics: whether they are on (null: off), the month of the last report, and when the next one is due.
  analytics: jsonb('analytics'),
  // Ideas: whether the admin turned them off for everyone.
  ideas: jsonb('ideas').$type<IdeasServerSettings>(),
  // Website icons: whether an outside service is asked for one that the website does not give.
  siteIconsOutside: boolean('site_icons_outside').notNull().default(true),
  updatedAt: timestamp('updated_at')
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

// Secrets of the server's settings (search keys, the Yana Cloud credential), sealed with SECRETS_KEY.
export const serverSecrets = pgTable('server_secrets', {
  name: text('name').primaryKey(),
  sealed: text('sealed').notNull(),
});

// The one-time link that lets the first person create the admin account. Only a digest of the token is kept.
export const setupLinks = pgTable('setup_links', {
  tokenHash: text('token_hash').primaryKey(),
  expiresAt: timestamp('expires_at').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const aiConnections = pgTable('ai_connections', {
  id: uuid('id').primaryKey().defaultRandom(),
  provider: text('provider').notNull(),
  label: text('label').notNull(),
  baseUrl: text('base_url'),
  credential: text('credential').notNull(),
  // Whether the admin has it on: one that is off is offered to nobody and used for nothing.
  enabled: boolean('enabled').notNull().default(true),
  models: jsonb('models').notNull().default(sql`'[]'::jsonb`),
  // The ids of the chat models that the admin turned off: nobody is offered them.
  disabledModels: jsonb('disabled_models').notNull().default(sql`'[]'::jsonb`),
  embeddingModels: jsonb('embedding_models').notNull().default(sql`'[]'::jsonb`),
  transcriptionModels: jsonb('transcription_models').notNull().default(sql`'[]'::jsonb`),
  // Null: a connection from before pictures, whose list is read when the server starts.
  imageModels: jsonb('image_models'),
  // The same for videos.
  videoModels: jsonb('video_models'),
  // The context window of each model, in tokens, beyond what the model list says (`ModelLimits` in the contracts): a
  // limit learned from a refusal for length, and a size the admin entered for a model of their own server.
  limits: jsonb('limits').notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const spaces = pgTable(
  'spaces',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    photo: text('photo'),
    timeZone: text('time_zone'),
    mainAssistantId: uuid('main_assistant_id'),
    // About you for this space: what the space's assistants read after the account's About you.
    aboutYou: text('about_you').notNull().default(''),
    // The person's settings for the ideas of the space (an `IdeasSettings`); null: never changed, so Yana's own.
    ideas: jsonb('ideas').$type<IdeasSettings>(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('spaces_user_id_idx').on(table.userId)],
);

export const assistants = pgTable(
  'assistants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    about: text('about').notNull().default(''),
    instructions: text('instructions').notNull().default(''),
    personality: text('personality'),
    // A kite id such as delta-sky; null: chosen from the id (the brand book's Default kite rule).
    kite: text('kite'),
    // Shown instead of the kite: a small square image as a data address.
    photo: text('photo'),
    // The assistant's own choices (a ModelRef, a ModelRef, an EffortLevel); null: the server's default.
    model: jsonb('model'),
    backgroundModel: jsonb('background_model'),
    effortLevel: text('effort_level', { enum: ['quick', 'balanced', 'thorough'] }),
    // Pause all: none of its routines starts on a schedule or from its address. Each keeps its own switch.
    routinesPaused: boolean('routines_paused').notNull().default(false),
    chatSearch: text('chat_search', { enum: ['off', 'keyword', 'semantic'] })
      .notNull()
      .default('keyword'),
    // Whether it writes a short description of each new file.
    describeFiles: boolean('describe_files').notNull().default(true),
    // Whether plugins are suggested for it, after its instructions change and in its chat.
    suggestions: boolean('suggestions').notNull().default(true),
    // Ideas for a first message, made from its instructions; null: not made yet.
    firstIdeas: jsonb('first_ideas').$type<SavedIdeas>(),
    // Ideas for a routine, made from its instructions; null: not made yet.
    routineIdeas: jsonb('routine_ideas').$type<SavedRoutineIdeas>(),
    // The voice that reads its replies (a VoiceChoice); null: the default voice.
    voice: jsonb('voice'),
    // Whether it has a computer of its own (the computer is made at its first use).
    computer: boolean('computer').notNull().default(true),
    // Its computer's size (small, standard, large, custom); null: the server's default size.
    computerSize: text('computer_size', { enum: ['small', 'standard', 'large', 'custom'] }),
    // Whether its computer stays awake when it is not used, and starts when Yana starts.
    alwaysOn: boolean('always_on').notNull().default(false),
    // The review of its chat every two weeks: the chat is read from `reviewedAt` on, when `reviewAt` has come.
    // A new assistant has its first after a week: that is when people still set it up.
    // `reviewRetry`: the last one failed, and is tried once more.
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }).notNull().defaultNow(),
    reviewAt: timestamp('review_at', { withTimezone: true }).notNull().default(sql`now() + interval '7 days'`),
    reviewRetry: boolean('review_retry').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('assistants_space_id_idx').on(table.spaceId)],
);

// An assistant's computer as the main server knows it; Docker, through the computer service, says whether it runs.
// state: starting while a start is under way, ready after it, asleep after a stop, problem when the last start
// failed (`problem` holds the reason).
export const computers = pgTable('computers', {
  assistantId: uuid('assistant_id')
    .primaryKey()
    .references(() => assistants.id, { onDelete: 'cascade' }),
  state: text('state', { enum: ['starting', 'ready', 'asleep', 'problem'] }).notNull(),
  problem: text('problem'),
  // The computer service's code for it (image, docker, not-ready, not-ours), for a translated text later.
  problemCode: text('problem_code'),
  // What the assistant's next computer call says once: its computer was rebuilt or updated, so programs installed with
  // sudo are gone; or its files were restored from a backup.
  notice: text('notice', { enum: ['rebuilt', 'updated', 'restored'] }),
  lastUsedAt: timestamp('last_used_at').defaultNow().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// What the computer service must still remove after an assistant, a space or a person was deleted: tried again
// every minute until the service confirms.
export const computerRemovals = pgTable('computer_removals', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind', { enum: ['assistant', 'space'] }).notNull(),
  targetId: uuid('target_id').notNull(),
  tries: integer('tries').notNull().default(0),
  lastError: text('last_error'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// A command of a reply, recorded before it is sent to the computer. When a reply runs again after a restart, a call
// recorded here without a saved result is not sent a second time. Kept a day.
export const computerCalls = pgTable(
  'computer_calls',
  {
    workflowId: text('workflow_id').notNull(),
    callId: text('call_id').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.workflowId, table.callId] })],
);

// Yana's read-only copy of a file of Files on an assistant's computer, by its name in ~/Files there. Removed 7 days after
// it was last taken, and when the file is deleted; `file_id` stays until then.
export const computerCopies = pgTable(
  'computer_copies',
  {
    assistantId: uuid('assistant_id')
      .notNull()
      .references(() => assistants.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id').notNull(),
    name: text('name').notNull(),
    takenAt: timestamp('taken_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.assistantId, table.fileId] })],
);

// A command that goes on in the background of an assistant's computer; its end is a notice in the chat, which the
// assistant's follow-up answers. `id` is the command's run id there. Ended ones are kept a day, with their output there.
export const computerJobs = pgTable(
  'computer_jobs',
  {
    id: uuid('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    assistantId: uuid('assistant_id')
      .notNull()
      .references(() => assistants.id, { onDelete: 'cascade' }),
    // The reply that started it, and the call's line in it.
    replyId: uuid('reply_id').notNull(),
    callId: text('call_id').notNull(),
    // The routine's run that waits for its end, instead of a reply; `replyId` is then the run too.
    runId: uuid('run_id'),
    // With the space's vault values taken out.
    command: text('command').notNull(),
    status: text('status', { enum: ['running', 'done', 'failed', 'stopped'] })
      .notNull()
      .default('running'),
    exitCode: integer('exit_code'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (table) => [index('computer_jobs_assistant_status_idx').on(table.assistantId, table.status)],
);

// The videos that assistants make, at a provider that makes them in the background.
export const videoJobs = pgTable(
  'video_jobs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    assistantId: uuid('assistant_id')
      .notNull()
      .references(() => assistants.id, { onDelete: 'cascade' }),
    // The reply that started it, its try, and the call's line in it.
    replyId: uuid('reply_id').notNull(),
    callId: text('call_id').notNull(),
    attempt: integer('attempt').notNull(),
    // The model that makes it, and the provider's id of it: null until the provider has answered.
    connectionId: uuid('connection_id').notNull(),
    model: text('model').notNull(),
    providerJob: text('provider_job'),
    name: text('name').notNull(),
    description: text('description').notNull(),
    status: text('status', { enum: ['running', 'done', 'failed', 'stopped'] })
      .notNull()
      .default('running'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (table) => [
    // One at a time for each assistant.
    uniqueIndex('video_jobs_running_idx').on(table.assistantId).where(sql`${table.status} = 'running'`),
    index('video_jobs_reply_idx').on(table.replyId),
  ],
);

// A reminder follows the space's clock: 09:00 stays 09:00 if the space changes time zone.
export const routines = pgTable(
  'routines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    assistantId: uuid('assistant_id')
      .notNull()
      .references(() => assistants.id, { onDelete: 'cascade' }),
    name: text('name'),
    message: text('message').notNull(),
    kind: text('kind', { enum: ['reminder', 'work'] })
      .notNull()
      .default('reminder'),
    onlyWhenNeeded: boolean('only_when_needed').notNull().default(false),
    endAfterReport: boolean('end_after_report').notNull().default(false),
    failures: integer('failures').notNull().default(0),
    // Distinct causes already reported during this streak, newest first.
    causes: jsonb('causes').$type<RoutineFailure[]>().notNull().default(sql`'[]'::jsonb`),
    autoPaused: boolean('auto_paused').notNull().default(false),
    // Work started by requests to its own address. `enabled` says whether it accepts them; the key is kept as a digest.
    webhook: boolean('webhook').notNull().default(false),
    hookKey: text('hook_key').unique(),
    // Sealed signing secrets: the one Yana made for GitHub, and one pasted from a Standard Webhooks sender.
    hookGithub: text('hook_github'),
    hookStandard: text('hook_standard'),
    // A task's own model for the whole run (connection, model, reasoning effort); null is the assistant's model.
    model: jsonb('model'),
    // Each run gets a read-only copy of the assistant's open work.
    openWork: boolean('open_work').notNull().default(false),
    // Started by requests to its address, it may use the assistant's computer. Others may without it.
    computer: boolean('computer').notNull().default(false),
    // The same for reading the files in Files.
    files: boolean('files').notNull().default(false),
    // Requests refused by the hourly limit since one was last accepted.
    hookRefused: integer('hook_refused').notNull().default(0),
    hookRefusedAt: timestamp('hook_refused_at', { withTimezone: true }),
    // Only start when: requests that do not match are answered and dropped, and counted since the filter was saved.
    hookFilter: jsonb('hook_filter').$type<HookFilter>(),
    hookIgnored: integer('hook_ignored').notNull().default(0),
    hookIgnoredAt: timestamp('hook_ignored_at', { withTimezone: true }),
    // Started when a web page changes, or when a plugin has something new: what to check, what the last check found, what
    // was there then (the page's lines, or the marks of the items seen), and the next check.
    watch: jsonb('watch').$type<PageWatch>(),
    pluginCheck: jsonb('plugin_check').$type<PluginCheck>(),
    watchState: jsonb('watch_state').$type<PageCheck & { failures: number; failingSince: string | null }>(),
    watchText: text('watch_text'),
    nextCheckAt: timestamp('next_check_at', { withTimezone: true }),
    // Manual work has no schedule.
    date: text('date'),
    time: text('time'),
    // date/time advance with the timer. The original local anchor stays fixed, including while paused.
    start: jsonb('start').$type<LocalMinute>(),
    repeat: jsonb('repeat').$type<Repeat>(),
    enabled: boolean('enabled').notNull().default(true),
    done: boolean('done').notNull().default(false),
    // Only a check of the current occurrence may fire. Edits and switches replace it.
    occurrenceId: uuid('occurrence_id').notNull().defaultRandom().unique(),
    // A reminder for an item of open work: deleted when the item is done or deleted.
    openWorkId: uuid('open_work_id').references(() => openWork.id, { onDelete: 'cascade' }),
    // Started when the person's phone arrives at or leaves a saved place, instead of a schedule. Once: done after the
    // first start. Deleting the place pauses the routine and leaves it without a place.
    placeId: uuid('place_id').references((): AnyPgColumn => places.id, { onDelete: 'set null' }),
    placeEvent: text('place_event', { enum: ['arrive', 'leave'] }),
    placeOnce: boolean('place_once').notNull().default(false),
    // When the phone saw the last start: another within 10 minutes is the phone wavering at the edge of the circle.
    placeFiredAt: timestamp('place_fired_at', { withTimezone: true }),
    // The group where it was asked for: it writes there while its assistant is a member, else in the assistant's chat.
    groupId: uuid('group_id').references((): AnyPgColumn => groups.id, { onDelete: 'set null' }),
  },
  (table) => [
    index('routines_assistant_idx').on(table.assistantId),
    index('routines_group_idx').on(table.groupId).where(sql`${table.groupId} is not null`),
    index('routines_place_idx').on(table.placeId).where(sql`${table.placeId} is not null`),
    index('routines_check_idx').on(table.nextCheckAt).where(sql`${table.nextCheckAt} is not null`),
    index('routines_open_work_idx').on(table.openWorkId).where(sql`${table.openWorkId} is not null`),
  ],
);

export const routineRuns = pgTable(
  'routine_runs',
  {
    id: uuid('id').primaryKey(),
    routineId: uuid('routine_id')
      .notNull()
      .references(() => routines.id, { onDelete: 'cascade' }),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    firedAt: timestamp('fired_at', { withTimezone: true }).notNull().defaultNow(),
    // A task can wait in the queue before it starts, or finish just before the next timer check.
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    // A delayed retry keeps the same history row and the same active slot.
    retryAt: timestamp('retry_at', { withTimezone: true }),
    retried: boolean('retried').notNull().default(false),
    // Tries after the first. A run waits through an AI outage with several tries, each its own workflow.
    attempts: integer('attempts').notNull().default(0),
    failure: text('failure').$type<RoutineFailure>(),
    timeZone: text('time_zone').notNull(),
    missed: integer('missed').notNull().default(0),
    manual: boolean('manual').notNull().default(false),
    watchRequest: uuid('watch_request').unique(),
    // How many requests to the routine's address this run handles.
    events: integer('events').notNull().default(0),
    status: text('status', { enum: ['running', 'complete', 'stopped', 'failed', 'quiet', 'skipped'] })
      .notNull()
      .default('complete'),
    // Skipped because the phone's report of an arrival or departure reached the server too late.
    late: boolean('late').notNull().default(false),
  },
  (table) => [
    index('routine_runs_history_idx').on(table.routineId, table.firedAt),
    uniqueIndex('routine_runs_active_idx').on(table.routineId).where(sql`${table.status} = 'running'`),
  ],
);

// Incoming routine work. Keep bodies only while the run may need them.
// Webhook receipts last a day; a plugin event ID can replay across longer outages.
export const routineEvents = pgTable(
  'routine_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    routineId: uuid('routine_id')
      .notNull()
      .references(() => routines.id, { onDelete: 'cascade' }),
    deliveryId: text('delivery_id'),
    // `github` for a request signed by GitHub; `event` is its event when it is a known one.
    source: text('source'),
    event: text('event'),
    body: text('body'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    // Assigned with the run that handles it; null while it waits, and after the run leaves the history.
    runId: uuid('run_id').references(() => routineRuns.id, { onDelete: 'set null' }),
    claimed: boolean('claimed').notNull().default(false),
  },
  (table) => [
    uniqueIndex('routine_events_delivery_idx').on(table.routineId, table.deliveryId),
    index('routine_events_waiting_idx').on(table.routineId, table.receivedAt).where(sql`${table.claimed} = false`),
    index('routine_events_run_idx').on(table.runId),
    index('routine_events_received_idx').on(table.receivedAt),
  ],
);

// The model information file of models.dev or LiteLLM: what each model supports and costs. One row, id 1, refreshed
// every day. `source` says which of the two it is; the copy saved before the column existed came from LiteLLM.
export const modelCatalog = pgTable('model_catalog', {
  id: integer('id').primaryKey().default(1),
  source: text('source', { enum: ['models.dev', 'litellm'] })
    .notNull()
    .default('litellm'),
  data: jsonb('data').notNull(),
  fetchedAt: timestamp('fetched_at').notNull(),
});

// The last copy of the plugin catalog that Yana Cloud publishes, as it came.
export const pluginCatalog = pgTable('plugin_catalog', {
  id: integer('id').primaryKey().default(1),
  data: jsonb('data').notNull(),
  fetchedAt: timestamp('fetched_at').notNull(),
});

// A group: several assistants of one space in one chat with the person.
export const groups = pgTable('groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  spaceId: uuid('space_id')
    .notNull()
    .references(() => spaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  // What it is for, in the person's words: every member reads it. Empty for none.
  purpose: text('purpose').notNull().default(''),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const groupMembers = pgTable(
  'group_members',
  {
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    assistantId: uuid('assistant_id')
      .notNull()
      .references(() => assistants.id, { onDelete: 'cascade' }),
    // The members' order, as the person chose them.
    position: integer('position').notNull(),
  },
  (table) => [primaryKey({ columns: [table.groupId, table.assistantId] })],
);

// A conversation: the private chat of an assistant (one per assistant), or the chat of a group.
export const chats = pgTable(
  'chats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    // Null in a group's chat.
    assistantId: uuid('assistant_id')
      .unique()
      .references(() => assistants.id, { onDelete: 'cascade' }),
    groupId: uuid('group_id')
      .unique()
      .references(() => groups.id, { onDelete: 'cascade' }),
    // The newest try of a reply that the person has seen: its seq and attempt, compared together, so that a reply that
    // failed, was seen and then succeeded on Try again is news again.
    readSeq: bigint('read_seq', { mode: 'number' }).notNull().default(0),
    readAttempt: integer('read_attempt').notNull().default(0),
    routineSeq: bigint('routine_seq', { mode: 'number' }).notNull().default(0),
    readRoutineSeq: bigint('read_routine_seq', { mode: 'number' }).notNull().default(0),
    // The last message removed by a reset, so reconnecting pages can discard older messages and summaries.
    deletedThrough: bigint('deleted_through', { mode: 'number' }).notNull().default(0),
    // The older part omitted for size, even when a summary has not been written yet.
    searchThrough: bigint('search_through', { mode: 'number' }).notNull().default(0),
    // A summary that could not be written after the reply with this seq: the next try waits until the chat has grown.
    summaryFailedSeq: bigint('summary_failed_seq', { mode: 'number' }),
    // Basic memory's save before a summary has read the messages up to this seq.
    memorySavedSeq: bigint('memory_saved_seq', { mode: 'number' }).notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [check('chats_one_owner', sql`(${table.assistantId} is null) <> (${table.groupId} is null)`)],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The order of a chat's messages. A message and its reply are written together, so their times are equal.
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity().notNull(),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['user', 'assistant'] }).notNull(),
    // In a group's chat: the member that writes a reply. Null in a private chat, and once that assistant is deleted.
    assistantId: uuid('assistant_id').references(() => assistants.id, { onDelete: 'set null' }),
    // In a group's chat, a message of the person: the members that answer it, one after another in this order.
    speakers: jsonb('speakers').$type<string[]>(),
    // Whether Yana chose `speakers`, for a message that named no one.
    chosen: boolean('chosen'),
    // In a group's chat, a message of the person sent with Reply: the reply it answers, as it was then.
    quote: jsonb('quote').$type<MessageQuote>(),
    text: text('text').notNull().default(''),
    routine: jsonb('routine').$type<RoutineMessage>(),
    // A reply is `streaming` while it is written. It ends as complete, stopped (by the person) or failed.
    status: text('status', { enum: ['complete', 'streaming', 'stopped', 'failed'] })
      .notNull()
      .default('complete'),
    // Which try of a reply this is: 1, and one more for each Try again.
    attempt: integer('attempt').notNull().default(1),
    // Why a reply failed, as a sentence for the person.
    error: text('error'),
    // The key of `error` in packages/text and its values, for a common reason: the web shows it in the person's language.
    errorKey: text('error_key'),
    errorValues: jsonb('error_values').$type<TextValues>(),
    // A reply's tool calls as the page shows them (`ToolCall` in the contracts), in the order they were made.
    tools: jsonb('tools').notNull().default(sql`'[]'::jsonb`),
    // The DBOS workflow that writes this try of the reply; a recovered workflow writes only while it is still this one.
    workflowId: text('workflow_id'),
    // The pages the AI's own search cited (`{ title, url }`).
    sources: jsonb('sources').notNull().default(sql`'[]'::jsonb`),
    // The effort limits ended the reply with a last turn: Keep going can take it on from `continuation` (its text so
    // far and its finished steps), until a new message is sent.
    continuable: boolean('continuable').notNull().default(false),
    continuation: jsonb('continuation'),
    // A message the person sent while a reply was being written: `waiting` for it to end, or `joined` to its task.
    delivery: text('delivery', { enum: ['waiting', 'joined'] }),
    // A reply that took on the task of another reply, which ended so that the person's messages could join: its id.
    continues: uuid('continues'),
    // A message of the person, with Advanced memory: the <memory> block that its reply added to it, exactly as sent,
    // with the facts in it, so that every later request sends the message the same (the provider's cache). An empty
    // block: decided, nothing new. Null: not decided (a message from before, or no reply with Advanced memory yet).
    // Never shown, searched or summarized.
    memory: jsonb('memory').$type<StoredRecall>(),
    // A message of the person that they spoke to the phone as a quick note while the app stayed closed: when.
    spokenAt: timestamp('spoken_at', { withTimezone: true }),
    // A reply: the model that writes it (`connectionId:model`), and when it ended. The quiet time of the follow-up
    // rule of attached files counts from the end of the previous reply.
    model: text('model'),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    // A reminder snoozed until then; the timer sends its words again.
    snoozeAt: timestamp('snooze_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('messages_chat_seq_idx').on(table.chatId, table.seq),
    // A chat has one reply in progress at most.
    uniqueIndex('messages_one_streaming_idx').on(table.chatId).where(sql`${table.status} = 'streaming'`),
    // The few replies that keep what Keep going or a later reply of their task goes on from, for the hourly expiry.
    index('messages_continuation_idx').on(table.id).where(sql`${table.continuation} is not null`),
    index('messages_snooze_idx').on(table.snoozeAt).where(sql`${table.snoozeAt} is not null`),
  ],
);

// Whose reply a message is, in a query of `messages` with its `chats`: the chat's assistant, or in a group's chat the
// member that wrote it.
export const writerId = sql<string | null>`coalesce(${chats.assistantId}, ${messages.assistantId})`;

// A receipt for a change made by the assistant. It outlives cancellation, but not a chat reset.
export const routineChanges = pgTable(
  'routine_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    replyId: uuid('reply_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    workflowId: text('workflow_id').notNull(),
    step: integer('step').notNull(),
    callId: text('call_id').notNull(),
    routineId: uuid('routine_id').notNull(),
    occurrenceId: uuid('occurrence_id'),
    before: jsonb('before').$type<Reminder>(),
    summary: text('summary').notNull(),
    undone: boolean('undone').notNull().default(false),
  },
  (table) => [uniqueIndex('routine_changes_call_idx').on(table.replyId, table.workflowId, table.step, table.callId)],
);

// What an idea rests on: a thing of the person that the round read, by its id (a message, a file, a memory, an open
// work, a routine), or their own words about themselves.
export type IdeaSourceRef = {
  // `plugin` (its id) and `web`: what the round read by itself.
  kind: 'message' | 'file' | 'memory' | 'openWork' | 'routine' | 'aboutYou' | 'spaceAbout' | 'plugin' | 'web';
  id: string;
};

// An idea on a person's Ideas page in a space: what one of their assistants could do next. It is `new` until the person
// has seen it, and ends as `done` (its message was sent), `refused` (Not for me, which is remembered) or `gone` (what it
// rests on was removed or turned off).
export const ideas = pgTable(
  'ideas',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    // The assistant whose chat the idea opens. Null once it is deleted: the idea is then off the page, and a refused
    // one stays, so that it does not come back from another assistant.
    assistantId: uuid('assistant_id').references(() => assistants.id, { onDelete: 'set null' }),
    picture: text('picture').$type<IdeaPicture>().notNull(),
    title: text('title').notNull(),
    text: text('text').notNull(),
    // The part of `text` that names the source, and where its link leads; null once that place is gone.
    linked: jsonb('linked').$type<Idea['linked']>(),
    action: text('action').notNull(),
    message: text('message').notNull(),
    sources: jsonb('sources').$type<IdeaSourceRef[]>().notNull().default(sql`'[]'::jsonb`),
    // Its place among the ideas of its round: the most pressing first.
    rank: integer('rank').notNull().default(0),
    state: text('state', { enum: ['new', 'seen', 'done', 'refused', 'gone'] })
      .notNull()
      .default('new'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    seenAt: timestamp('seen_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (table) => [index('ideas_space_idx').on(table.userId, table.spaceId, table.state)],
);

// The rounds that make a person's ideas in a space: one row for each. When the last one ran and how it ended (a round
// that found nothing counts), the person's newest message then, and when they last opened the page.
export const ideaRounds = pgTable(
  'idea_rounds',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    ranAt: timestamp('ran_at', { withTimezone: true }),
    // `failedAgain`: the second failure in a row, which is not tried again the next day.
    outcome: text('outcome', { enum: ['ideas', 'none', 'failed', 'failedAgain'] }),
    messageSeq: bigint('message_seq', { mode: 'number' }).notNull().default(0),
    openedAt: timestamp('opened_at', { withTimezone: true }),
    // The model of the last round took no tools: it read no plugin and no page of the web.
    noTools: boolean('no_tools').notNull().default(false),
  },
  (table) => [primaryKey({ columns: [table.userId, table.spaceId] })],
);

// A line that an assistant suggested for the person's About you, and the person's decision: the one record of it (the
// reply's call holds only its id and texts). Waiting ones go with their chat's messages and their assistant; a dismissed
// one stays for the person, without its assistant, so that the same text is not suggested again.
export const aboutYouSuggestions = pgTable(
  'about_you_suggestions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    assistantId: uuid('assistant_id').references(() => assistants.id, { onDelete: 'set null' }),
    chatId: uuid('chat_id').references(() => chats.id, { onDelete: 'set null' }),
    replyId: uuid('reply_id').references(() => messages.id, { onDelete: 'set null' }),
    // The reply's try and its call, which a recovered reply calls again.
    workflowId: text('workflow_id').notNull(),
    callId: text('call_id').notNull(),
    content: text('content').notNull(),
    replaces: text('replaces'),
    status: text('status', { enum: ['waiting', 'added', 'dismissed'] })
      .notNull()
      .default('waiting'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('about_you_suggestions_call_idx').on(table.replyId, table.workflowId, table.callId),
    index('about_you_suggestions_user_idx').on(table.userId, table.status),
  ],
);

// A copy kept by the person in a space. Removing its chat clears the link but keeps the author and the answer.
export const savedReplies = pgTable(
  'saved_replies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id')
      .unique()
      .references(() => messages.id, { onDelete: 'set null' }),
    assistantId: uuid('assistant_id').notNull(),
    assistantName: text('assistant_name').notNull(),
    // The group's name when the reply was saved. Null for a reply of a private chat.
    groupName: text('group_name'),
    kite: text('kite').notNull(),
    title: text('title').notNull(),
    text: text('text').notNull(),
    sources: jsonb('sources').notNull(),
    savedAt: timestamp('saved_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('saved_replies_owner_idx').on(table.userId, table.spaceId, table.savedAt)],
);

// An assistant's notes about its person, one note to a line: Basic memory.
export const memoryNotes = pgTable('memory_notes', {
  assistantId: uuid('assistant_id')
    .primaryKey()
    .references(() => assistants.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  content: text('content').notNull().default(''),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  // When its lines became facts, the first time the assistant worked with Advanced memory. The notes are kept.
  convertedAt: timestamp('converted_at', { withTimezone: true }),
});

// A pgvector vector of any size: the size is the embedding model's, which the admin can change.
const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => 'vector',
  toDriver: (value) => JSON.stringify(value),
  fromDriver: (value) => JSON.parse(value) as number[],
});

// Only for Semantic chat search. The text stays on the original message; long messages have several parts.
export const messageEmbeddings = pgTable(
  'message_embeddings',
  {
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    start: integer('start').notNull(),
    model: text('model').notNull(),
    embedding: vector('embedding').notNull(),
  },
  (table) => [primaryKey({ columns: [table.messageId, table.start] })],
);

// An assistant's facts about its person: Advanced memory.
export const memoryFacts = pgTable(
  'memory_facts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assistantId: uuid('assistant_id')
      .notNull()
      .references(() => assistants.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    kind: text('kind', { enum: ['fact', 'preference'] })
      .notNull()
      .default('fact'),
    // Who saved it: the assistant in a reply, the assistant learning after one, the person, or Basic's notes.
    source: text('source', { enum: ['chat', 'learned', 'person', 'notes'] }).notNull(),
    embedding: vector('embedding'),
    // The `connection:model` that made the embedding.
    embeddingModel: text('embedding_model'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('memory_facts_assistant_idx').on(table.assistantId, table.updatedAt)],
);

// The summaries of a chat's older part, newest last. Each takes in the one before it and covers the chat up to
// `throughSeq`; later requests carry the newest, followed by the messages after it.
export const chatSummaries = pgTable(
  'chat_summaries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    throughSeq: bigint('through_seq', { mode: 'number' }).notNull(),
    text: text('text').notNull(),
    // The first and the last time of the messages it covers.
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
    // The writer, as `connectionId:model`.
    model: text('model').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('chat_summaries_chat_through_idx').on(table.chatId, table.throughSeq)],
);

// The estimate of a call. `provider`: the connection's kind when the call was made (which says plan or API key);
// `earlier`: priced after the fact, for a call made before Yana kept prices; `pending`: waiting for the model catalog.
// `usd`: a decimal number as text, set only when `status` is `priced`.
// A message's stored memory block (`messages.memory`): the block as sent, and its facts as they were then.
export type StoredRecall = {
  block: string;
  facts: { id: string; content: string; kind: 'fact' | 'preference' }[];
};

export type UsageCost = {
  provider: string | null;
  earlier: boolean;
  status: 'priced' | 'no-price' | 'missing-counts' | 'pending';
  usd: string | null;
};

// One row for each model call Yana makes: what it was for, and the tokens the provider said it took (null for what it
// did not say). Never a prompt or what the model wrote.
export const aiUsage = pgTable(
  'ai_usage',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    assistantId: uuid('assistant_id').references(() => assistants.id, { onDelete: 'set null' }),
    // The space of the assistant when the call was made: it stays when the assistant is deleted.
    spaceId: uuid('space_id').references(() => spaces.id, { onDelete: 'set null' }),
    chatId: uuid('chat_id').references(() => chats.id, { onDelete: 'set null' }),
    messageId: uuid('message_id'),
    attempt: integer('attempt'),
    // Usage outlives the short run history and the saved routine, as it outlives chat messages.
    routineId: uuid('routine_id'),
    routineRunId: uuid('routine_run_id'),
    kind: text('kind', {
      enum: [
        'reply',
        'routine',
        'learn',
        'memory-save',
        'summary',
        'embed',
        'draft',
        'about-you',
        'review',
        'judge',
        'describe',
        'ask',
        'select',
        'image',
        'video',
        'ideas',
      ],
    }).notNull(),
    connectionId: uuid('connection_id').references(() => aiConnections.id, { onDelete: 'set null' }),
    model: text('model').notNull(),
    // The model call within its request, from 0.
    step: integer('step').notNull().default(0),
    // The reply's DBOS workflow: a step that DBOS replays after a restart is counted once.
    workflowId: text('workflow_id'),
    // Yana's own count of what the first call of a reply sent, before any multiplier: with `input`, it calibrates.
    estimate: integer('estimate'),
    // What the pictures of that call count, apart from the text: left out of the calibration.
    images: integer('images'),
    input: integer('input'),
    output: integer('output'),
    cacheRead: integer('cache_read'),
    cacheWrite: integer('cache_write'),
    reasoning: integer('reasoning'),
    // What the call cost at the catalog's prices, kept so that a later price never changes it (`UsageCost`).
    cost: jsonb('cost').$type<UsageCost>(),
  },
  (table) => [
    index('ai_usage_chat_idx').on(table.chatId, table.createdAt),
    index('ai_usage_created_idx').on(table.createdAt),
    index('ai_usage_space_idx').on(table.spaceId, table.createdAt),
    index('ai_usage_run_idx').on(table.routineRunId).where(sql`${table.routineRunId} is not null`),
    uniqueIndex('ai_usage_workflow_step_idx')
      .on(table.workflowId, table.step)
      .where(sql`${table.workflowId} is not null`),
  ],
);

// What people dictated and had read aloud through an AI provider: how much, never the sound or the words. Apart from
// `ai_usage`, which counts tokens. The voice notes of plugins are in `speech_jobs`.
export const voiceUsage = pgTable(
  'voice_usage',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    kind: text('kind', { enum: ['dictation', 'read-aloud'] }).notNull(),
    provider: text('provider').notNull(),
    // Null when the provider names no model.
    model: text('model'),
    // Milliseconds of a dictation, characters of a text read aloud.
    amount: integer('amount').notNull(),
  },
  (table) => [index('voice_usage_created_idx').on(table.createdAt)],
);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

// The pictures of an assistant's screen that its screen tools took in a reply: the PNG, for the model and the page.
// Deleted with the reply.
export const screenPictures = pgTable(
  'screen_pictures',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    data: bytea('data').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('screen_pictures_message_idx').on(table.messageId)],
);

// What Read aloud made of a piece of a reply, kept for a day so that reading it again calls no voice. `key` is a hash
// of the connection and the words of the piece: a reply tried again, or another voice, is made again.
export const speechCache = pgTable(
  'speech_cache',
  {
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    piece: integer('piece').notNull(),
    key: text('key').notNull(),
    mimeType: text('mime_type').notNull(),
    audio: bytea('audio').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('speech_cache_message_piece_idx').on(table.messageId, table.piece),
    index('speech_cache_created_idx').on(table.createdAt),
  ],
);

// The files of an assistant, within one person's account: the original is kept unchanged on the files volume, in a
// folder named by the id. Only that person, with that assistant, can reach it.
export const files = pgTable(
  'files',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    // Whose it is: an assistant's, or a group's (`groupId`), which every member of the group reads. One of the two.
    assistantId: uuid('assistant_id').references(() => assistants.id, { onDelete: 'cascade' }),
    groupId: uuid('group_id').references(() => groups.id, { onDelete: 'cascade' }),
    // The original name, as shown.
    name: text('name').notNull(),
    // For the icon and the preview: text, markdown, csv, json, code, image or pdf.
    kind: text('kind').notNull(),
    // For download, as `text/plain; charset=utf-8`.
    mediaType: text('media_type').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
    // The length of its text in characters, for the size check before sending.
    chars: integer('chars').notNull(),
    // A picture: the size of its resized copy in pixels, for the size check before sending. Null for text.
    width: integer('width'),
    height: integer('height'),
    // A PDF: how many pages it has. Null for other files.
    pages: integer('pages'),
    // The name shown, when the file was renamed; `name` stays the upload's name, which the disk and a retried upload
    // use.
    displayName: text('display_name'),
    // Its folder, one level; null for none. A folder exists only while a file has it.
    folder: text('folder'),
    // The person chose to keep it: the card of unused files does not ask about it again.
    keep: boolean('keep').notNull().default(false),
    // What the person wrote about it (at most 300 characters), for the assistant's search, or the line the assistant
    // wrote (`descriptionBy`: 'person' or 'assistant', null without one).
    description: text('description'),
    descriptionBy: text('description_by', { enum: ['person', 'assistant'] }),
    // Whether the assistant is to describe it: 'draft' (attached in the message box, not sent yet), 'waiting',
    // 'working' (claimed at `descriptionClaimedAt`), 'done' or 'skipped'; with the calls tried, and the message that
    // carried it from the chat, whose words go with it.
    descriptionState: text('description_state', { enum: ['draft', 'waiting', 'working', 'done', 'skipped'] })
      .notNull()
      .default('done'),
    descriptionTries: integer('description_tries').notNull().default(0),
    descriptionClaimedAt: timestamp('description_claimed_at', { withTimezone: true }),
    descriptionMessageId: uuid('description_message_id').references(() => messages.id, { onDelete: 'set null' }),
    // Where it was added: in Files, or in the chat's message box; 'assistant': written by an assistant in a reply.
    origin: text('origin', { enum: ['files', 'chat', 'assistant'] })
      .notNull()
      .default('files'),
    // Added in the message box, and no message carried it yet: only the box shows it. Not in Files, and no assistant
    // finds it. Send puts it in Files; taken off the message, or left for a week, it is deleted.
    unsent: boolean('unsent').notNull().default(false),
    // When the person viewed, downloaded or used it in the chat, or the assistant read it.
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    // The number of the content it has now, from 1. The one that it had before is in `file_versions`.
    version: integer('version').notNull().default(1),
    // Where that content is on the disk: a folder inside the file's own, or that folder itself (null).
    storedIn: text('stored_in'),
    // When and by which assistant it was changed to this content; null for the content it came with.
    changedAt: timestamp('changed_at', { withTimezone: true }),
    changedBy: uuid('changed_by').references(() => assistants.id, { onDelete: 'set null' }),
    // The reply that wrote this content: what it writes again takes the place of this. Null after a Restore.
    changedIn: uuid('changed_in'),
    // When the person restored this content, and whether an assistant is still to be told so before it writes over it.
    restoredAt: timestamp('restored_at', { withTimezone: true }),
    restoreUntold: boolean('restore_untold').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('files_owner_idx').on(table.userId, table.assistantId, table.createdAt),
    // The same bytes under the same name are the same file: an upload that is retried gives it back.
    uniqueIndex('files_same_idx').on(table.userId, table.assistantId, table.name, table.sha256),
    index('files_group_idx').on(table.groupId, table.createdAt),
    uniqueIndex('files_group_same_idx')
      .on(table.groupId, table.name, table.sha256)
      .where(sql`${table.groupId} is not null`),
    check('files_one_owner', sql`(${table.assistantId} is null) <> (${table.groupId} is null)`),
  ],
);

// A file attached to a person's message (one in this step). Its content is in the assistant's view while
// `leftViewAt` is null; it leaves once, for good. The name and kind are copied, so a deleted file's card keeps them.
export const messageFiles = pgTable(
  'message_files',
  {
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    // Its place among the message's files, from 0.
    position: integer('position').notNull().default(0),
    fileId: uuid('file_id').references(() => files.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    // The number of the content that it had when it was sent.
    version: integer('version').notNull().default(1),
    // Where the content that goes with the message ends, in characters of its text: the whole file, or the start of a
    // long one. Decided once, when the message is sent.
    end: integer('end'),
    // False when the message carries only a line that names the file: the assistant opens it with file_read.
    included: boolean('included').notNull().default(true),
    // A PDF that goes as itself (`pdf`) rather than as its text (null), as the message was fitted.
    form: text('form'),
    leftViewAt: timestamp('left_view_at', { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.messageId, table.position] })],
);

// What Files tells the person in an assistant's chat, apart from the conversation: that the files reached 1 GB
// (`storage`), or which files the assistant has not used for 3 months (`unused`, with their ids). One open notice of
// each kind per assistant.
export const fileNotices = pgTable(
  'file_notices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    // Whose files it is about: an assistant's, or a group's.
    assistantId: uuid('assistant_id').references(() => assistants.id, { onDelete: 'cascade' }),
    groupId: uuid('group_id').references(() => groups.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['storage', 'unused'] }).notNull(),
    fileIds: jsonb('file_ids').notNull().default(sql`'[]'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('file_notices_open_idx').on(table.assistantId, table.kind).where(sql`${table.closedAt} is null`),
    uniqueIndex('file_notices_group_open_idx').on(table.groupId, table.kind).where(sql`${table.closedAt} is null`),
    check('file_notices_one_owner', sql`(${table.assistantId} is null) <> (${table.groupId} is null)`),
  ],
);

// The other content of a file that an assistant changed: the one before it, or after a Restore the one that was undone.
// One for each file, with everything that a change of the content replaces (see the same columns of `files`).
export const fileVersions = pgTable('file_versions', {
  fileId: uuid('file_id')
    .primaryKey()
    .references(() => files.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  storedIn: text('stored_in'),
  name: text('name').notNull(),
  kind: text('kind').notNull(),
  mediaType: text('media_type').notNull(),
  size: integer('size').notNull(),
  sha256: text('sha256').notNull(),
  chars: integer('chars').notNull(),
  width: integer('width'),
  height: integer('height'),
  pages: integer('pages'),
  description: text('description'),
  descriptionBy: text('description_by', { enum: ['person', 'assistant'] }),
  changedAt: timestamp('changed_at', { withTimezone: true }),
  changedBy: uuid('changed_by').references(() => assistants.id, { onDelete: 'set null' }),
  // Its text, as `file_texts` holds the text of the present content.
  text: text('text'),
  textPages: jsonb('text_pages').$type<number[]>(),
});

// The decoded text of each file: what the assistant searches and reads in parts.
export const fileTexts = pgTable('file_texts', {
  fileId: uuid('file_id')
    .primaryKey()
    .references(() => files.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  // A PDF: where each page starts in `text`, from page 1. Its pages are named only as the model is given them.
  pages: jsonb('pages').$type<number[]>(),
});

// A part of a file that a reply's file_read gave the model: in view, in its place, under the follow-up rule of
// attachments. One row for each call of each try of the reply (its workflow).
export const fileReads = pgTable(
  'file_reads',
  {
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    workflowId: text('workflow_id').notNull(),
    callId: text('call_id').notNull(),
    fileId: uuid('file_id').references(() => files.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    start: integer('start').notNull(),
    end: integer('end').notNull(),
    // A PDF read as itself (`pdf`, start and end 0), or pictures of its pages (`pages`, start and end the first and
    // last page); null for a part of a text (characters).
    form: text('form'),
    leftViewAt: timestamp('left_view_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.messageId, table.workflowId, table.callId] })],
);

// A request of a reply for the person's approval before a tool call runs. One per request of the reply's workflow, in
// the order they were made (`seq`), so a reply recovered after a restart finds its own again. It is answered once:
// whoever answers (the person, Stop, a new message, deleting the assistant, the deadline) changes it from `waiting`
// first, then wakes the workflow.
export const approvals = pgTable(
  'approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    attempt: integer('attempt').notNull(),
    workflowId: text('workflow_id').notNull(),
    seq: integer('seq').notNull(),
    callId: text('call_id').notNull(),
    tool: text('tool').notNull(),
    // What the card says, written by Yana's code from the call's input.
    action: text('action').notNull(),
    detail: text('detail'),
    state: text('state', { enum: ['waiting', 'allowed', 'denied', 'expired'] })
      .notNull()
      .default('waiting'),
    // Who answered: the person, Stop, a new message, the assistant's deletion, or no one by the deadline. `never`: the
    // person's Never ask let it run without a card; `auto`: Auto's safety check did.
    how: text('how', { enum: ['person', 'stop', 'message', 'deleted', 'expired', 'never', 'auto'] }),
    // A plugin tool's card: the tool it asks for, and whether the person chose "Always allow" (which set its rule).
    pluginToolId: uuid('plugin_tool_id'),
    pluginAccountId: uuid('plugin_account_id'),
    pluginRelease: jsonb('plugin_release').$type<PluginToolRelease>(),
    // A card for a use of a vault item that can be allowed for good: the item, and the use.
    vaultItemId: uuid('vault_item_id'),
    vaultUse: text('vault_use', { enum: ['login', 'contact', 'read', 'change', 'run'] }),
    always: boolean('always').notNull().default(false),
    // A server's question to the person, and their answer (sealed), kept only until the call has gone on with it.
    // A question of a call that is held open has a negative `seq`.
    question: jsonb('question').$type<ServerQuestion>(),
    answer: text('answer'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('approvals_workflow_seq_idx').on(table.workflowId, table.seq),
    index('approvals_message_idx').on(table.messageId),
  ],
);

// What an assistant owes the person: a promise for later, or work that waits for something. At most OPEN_WORK_MAX open
// items per assistant; a done item is deleted 30 days after it was done, when the list is read or added to.
export const openWork = pgTable(
  'open_work',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assistantId: uuid('assistant_id')
      .notNull()
      .references(() => assistants.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    notes: text('notes').notNull().default(''),
    status: text('status', { enum: ['open', 'done'] })
      .notNull()
      .default('open'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    doneAt: timestamp('done_at', { withTimezone: true }),
  },
  (table) => [index('open_work_assistant_status_idx').on(table.assistantId, table.status)],
);

// An ask of the space's main assistant that runs in the background: it ends with a notice in the main assistant's
// chat, which its follow-up answers. `id` names the ask once (the main assistant's reply workflow and its call).
export const backgroundAsks = pgTable(
  'background_asks',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    mainId: uuid('main_id')
      .notNull()
      .references(() => assistants.id, { onDelete: 'cascade' }),
    assistantId: uuid('assistant_id')
      .notNull()
      .references(() => assistants.id, { onDelete: 'cascade' }),
    task: text('task').notNull(),
    // The main assistant's reply that started it, and the call's line in it.
    replyId: uuid('reply_id').notNull(),
    callId: text('call_id').notNull(),
    // The item that Yana added to the main assistant's open work for it, if the list had room.
    openWorkId: uuid('open_work_id'),
    status: text('status', { enum: ['running', 'done', 'failed', 'stopped'] })
      .notNull()
      .default('running'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (table) => [index('background_asks_space_status_idx').on(table.spaceId, table.status)],
);

// An item of a space's vault. `sealed` holds the value sealed with SECRETS_KEY together with the item's id, so that a
// sealed value copied to another row does not open. `details` holds only what is not secret (how a key is sent, the
// fixed headers); `hint` the last four characters. No route returns `sealed` or the value.
export const vaultItems = pgTable(
  'vault_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    kind: text('kind', {
      enum: ['login', 'apiKey', 'ssh', 'card', 'document', 'contact', 'variable', 'note'],
    }).notNull(),
    title: text('title').notNull(),
    note: text('note').notNull().default(''),
    address: text('address'),
    details: jsonb('details').notNull().default({}),
    sealed: text('sealed').notNull(),
    hint: text('hint').notNull().default(''),
    // Ask me each time: an assistant asks the person before each use.
    ask: boolean('ask').notNull().default(false),
    // The day it stops working (a card's from its expiry month), or null.
    expiresOn: date('expires_on', { mode: 'string' }),
    // The expiry day that the chat was last reminded of: a new date is reminded of again.
    remindedFor: date('reminded_for', { mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('vault_items_space_idx').on(table.spaceId, table.kind, table.title)],
);

// The icon of a website in a vault, once for the whole server. `png` is null when none was found.
export const siteIcons = pgTable('site_icons', {
  host: text('host').primaryKey(),
  png: bytea('png'),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull(),
});

// The assistants kept from a vault item. Every other assistant of the space may use it, also ones added later.
export const vaultItemExclusions = pgTable(
  'vault_item_exclusions',
  {
    itemId: uuid('item_id')
      .notNull()
      .references(() => vaultItems.id, { onDelete: 'cascade' }),
    assistantId: uuid('assistant_id')
      .notNull()
      .references(() => assistants.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.itemId, table.assistantId] })],
);

// Always allow on a card of the vault: the assistant no longer asks for this use of the item.
export const vaultItemAllows = pgTable(
  'vault_item_allows',
  {
    itemId: uuid('item_id')
      .notNull()
      .references(() => vaultItems.id, { onDelete: 'cascade' }),
    assistantId: uuid('assistant_id')
      .notNull()
      .references(() => assistants.id, { onDelete: 'cascade' }),
    use: text('use', { enum: ['login', 'contact', 'read', 'change', 'run'] }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.itemId, table.assistantId, table.use] })],
);

// A session in which the person confirmed it's them: until `until`, vault values can be shown and copied. Signing out
// ends it with the session.
export const vaultUnlocks = pgTable('vault_unlocks', {
  sessionId: text('session_id')
    .primaryKey()
    .references(() => session.id, { onDelete: 'cascade' }),
  until: timestamp('until', { withTimezone: true }).notNull(),
});

// A phone with the Yana app, one for each session there: signing out ends its notifications too. `relayToken` is
// Yana Cloud's name for it, for sending pushes; null when the person allows the app no notifications. `secretHash`: SHA-256 of the secret with which the app speaks for itself
// when its page is closed. `seenAt`: when the app was last opened.
export const phones = pgTable(
  'phones',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    sessionId: text('session_id')
      .notNull()
      .unique()
      .references(() => session.id, { onDelete: 'cascade' }),
    platform: text('platform', { enum: ['ios', 'android'] }).notNull(),
    relayToken: text('relay_token'),
    // The relay's token for the iPhone's widgets; null: there are none, or iOS is older than 26.
    widgetsToken: text('widgets_token'),
    // Whether the app can show a notification of new ideas.
    ideas: boolean('ideas').notNull().default(false),
    secretHash: text('secret_hash').notNull().unique(),
    // Whether the person approves sign-ins elsewhere on it.
    approves: boolean('approves').notNull().default(false),
    // When it last read the places that it watches; null: it never did, as without the person's leave to watch them.
    placesReadAt: timestamp('places_read_at', { withTimezone: true }),
    seenAt: timestamp('seen_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('phones_user_idx').on(table.userId)],
);

// The phone's sign-in owns setup and removal. On ordinary expiry the confirmed grant
// detaches before cleanup. Explicit sign-out and revocation still cascade.
export const watchGrants = pgTable('watch_grants', {
  link: uuid('link').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  sessionId: text('session_id')
    .unique()
    .references(() => session.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  removalHash: text('removal_hash').notNull(),
  // Only an acknowledged handoff has no deadline.
  pendingUntil: timestamp('pending_until', { withTimezone: true }),
});

// What the person gave on a card that asked for an API key: the key saved, or chosen from the vault. The reply's call
// reads it once the card is answered.
export const vaultAsks = pgTable('vault_asks', {
  approvalId: uuid('approval_id')
    .primaryKey()
    .references(() => approvals.id, { onDelete: 'cascade' }),
  itemId: uuid('item_id').references(() => vaultItems.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// The latest events of a vault item, newest kept: only its 20 newest stay.
export const vaultEvents = pgTable(
  'vault_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => vaultItems.id, { onDelete: 'cascade' }),
    what: text('what', {
      enum: [
        'added',
        'imported',
        'changed',
        'keyReplaced',
        'access',
        'shown',
        'copied',
        'copiedFrom',
        'copiedTo',
        'used',
        'trusted',
      ],
    }).notNull(),
    // The label of a login's hidden field that was shown or copied; for a copy, the other space's name; for a use, the
    // assistant, the method and the address without its query.
    field: text('field'),
    at: timestamp('at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('vault_events_item_idx').on(table.itemId, table.at)],
);

// A space's limit on the payments its assistants make: for a day, week or month (`total`), for one purchase (`each`), or
// both. Amounts are in thousandths of the currency.
export const vaultPayLimits = pgTable('vault_pay_limits', {
  spaceId: uuid('space_id')
    .primaryKey()
    .references(() => spaces.id, { onDelete: 'cascade' }),
  currency: text('currency').$type<PayLimit['currency']>().notNull(),
  total: bigint('total', { mode: 'number' }),
  period: text('period', { enum: ['day', 'week', 'month'] }).notNull(),
  each: bigint('each', { mode: 'number' }),
});

// The presses that paid, as the page showed them: counted just before the press. `callKey` names the reply's call, so
// that a recovered reply counts it once. The 50 newest stay, and those of the last month.
export const vaultPayments = pgTable(
  'vault_payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    assistantId: uuid('assistant_id').references(() => assistants.id, { onDelete: 'set null' }),
    callKey: text('call_key').notNull().unique(),
    site: text('site').notNull(),
    // The total as the page showed it; null when none could be read. `currency` is null for a sign Yana does not know.
    shown: text('shown'),
    amount: bigint('amount', { mode: 'number' }),
    currency: text('currency'),
    at: timestamp('at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('vault_payments_space_idx').on(table.spaceId, table.at)],
);

// A person's saved places: Home, Work, Gym. Their own, for all their assistants in every space; names are unique for
// each person whatever their case.
export const places = pgTable(
  'places',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    radiusM: integer('radius_m').notNull(),
    address: text('address'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('places_user_name_idx').on(table.userId, sql`lower(${table.name})`)],
);

// Keep the original owner label after account deletion until the manager confirms cleanup.
export const managedPlugins = pgTable(
  'managed_plugins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    owner: text('owner').notNull(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    plugin: text('plugin').notNull(),
    image: text('image').notNull(),
    policy: jsonb('policy').$type<ManagedPolicy>().notNull().default({ access: 'linked' }),
    companionSkills: jsonb('companion_skills').$type<SkillInput[]>(),
    // Sealed personal key for the reviewed installation, never an account credential.
    credential: text('credential'),
    credentialRejected: boolean('credential_rejected').notNull().default(false),
    credentialRevision: integer('credential_revision').notNull().default(0),
    statusSupport: boolean('status_support'),
    statusCheckedAt: timestamp('status_checked_at', { withTimezone: true }),
    // Only for routing to an existing process while the update downloads. Never reinstall this pin automatically.
    previousImage: text('previous_image'),
    previousPolicy: jsonb('previous_policy').$type<ManagedPolicy>(),
    desired: text('desired', { enum: ['running', 'paused', 'retain', 'delete'] })
      .notNull()
      .default('running'),
    state: text('state', {
      enum: ['pending', 'running', 'paused', 'retained', 'blocked', 'failed', 'starting', 'attention'],
    })
      .notNull()
      .default('pending'),
    failures: integer('failures').notNull().default(0),
    retryAt: timestamp('retry_at', { withTimezone: true }),
    revision: integer('revision').notNull().default(0),
  },
  (table) => [uniqueIndex('managed_plugins_owner_plugin_idx').on(table.owner, table.plugin)],
);

// A private credential awaiting connector acknowledgement, including an interrupted handoff.
export const managedRevocations = pgTable(
  'managed_revocations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    installation: uuid('installation')
      .notNull()
      .references(() => managedPlugins.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id'),
    credential: text('credential').notNull(),
    failures: integer('failures').notNull().default(0),
    retryAt: timestamp('retry_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('managed_revocations_retry_idx').on(table.retryAt)],
);

// A person's plugins: in step 1, skill plugins they wrote. Every row belongs to one person; their assistants use a
// plugin through `assistant_plugins`.
export const plugins = pgTable(
  'plugins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['own', 'github', 'server'] }).notNull(),
    name: text('name').notNull(),
    // A server's short name in its tools' names (`<slug>__<tool>`): made once when it is added, never changed by a
    // rename, so the names in earlier replies stay. Empty for skill plugins.
    slug: text('slug').notNull().default(''),
    // Where it came from (a GitHub address), and the commit it is pinned to. Empty and null for the person's own.
    source: text('source').notNull().default(''),
    commit: text('commit'),
    // For its updates: the skills it takes when a list named only some, and whether it follows the catalog.
    origin: jsonb('origin').$type<{ only?: string[]; listed?: true }>().notNull().default({}),
    // The servers a package from GitHub names. The person connects each as a plugin of its own, found by its address.
    servers: jsonb('servers').$type<PackageServer[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('plugins_user_idx').on(table.userId)],
);

// A skill of a plugin, as an Agent Skills `SKILL.md`: its name, when to use it, its instructions, and the text files
// beside it (path → text).
export const pluginSkills = pgTable(
  'plugin_skills',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pluginId: uuid('plugin_id')
      .notNull()
      .references(() => plugins.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull(),
    instructions: text('instructions').notNull(),
    files: jsonb('files').$type<Record<string, string>>().notNull().default({}),
    // When an assistant last loaded it in a reply. Null: not since this was first recorded.
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
  (table) => [uniqueIndex('plugin_skills_plugin_name_idx').on(table.pluginId, table.name)],
);

// A remote MCP server of a plugin: its address and, sealed, the headers it is sent (a key), with the last error a
// call met.
export const pluginServers = pgTable('plugin_servers', {
  pluginId: uuid('plugin_id')
    .primaryKey()
    .references(() => plugins.id, { onDelete: 'cascade' }),
  // A program's page, with its version.
  address: text('address').notNull(),
  // A program that runs on the assistant's computer, rather than a server on the internet. Its accounts keep its
  // variables where others keep a header.
  program: jsonb('program').$type<PluginProgram>(),
  serverName: text('server_name').notNull().default(''),
  lastError: text('last_error'),
  lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
});

// A tool of a server, as it was when the person added it: replies offer this definition, never the server's live one.
export const pluginTools = pgTable(
  'plugin_tools',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pluginId: uuid('plugin_id')
      .notNull()
      .references(() => plugins.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull(),
    schema: jsonb('schema').$type<Record<string, unknown>>().notNull(),
    readOnly: boolean('read_only').notNull().default(false),
    hash: text('hash').notNull(),
    // The address of its view on the server (`ui://…`), or null.
    view: text('view'),
    // Who may call it, as the server says: an assistant, its views, or both.
    callers: text('callers', { enum: ['both', 'assistant', 'views'] })
      .notNull()
      .default('both'),
  },
  (table) => [uniqueIndex('plugin_tools_plugin_name_idx').on(table.pluginId, table.name)],
);

// A page that a server gives for views, kept once for all the replies that show it.
export const pluginViewPages = pgTable(
  'plugin_view_pages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pluginId: uuid('plugin_id')
      .notNull()
      .references(() => plugins.id, { onDelete: 'cascade' }),
    hash: text('hash').notNull(),
    html: text('html').notNull(),
    // The addresses it may load from, as the server names them.
    csp: jsonb('csp').$type<ViewCsp>().notNull(),
  },
  (table) => [uniqueIndex('plugin_view_pages_plugin_hash_idx').on(table.pluginId, table.hash)],
);

// The view of one call of a reply: the page, and what the call was given and gave. It goes with the message and with
// the plugin.
export const pluginViews = pgTable(
  'plugin_views',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    pageId: uuid('page_id')
      .notNull()
      .references(() => pluginViewPages.id, { onDelete: 'cascade' }),
    tool: text('tool').notNull(),
    // The account of the call, for the tools that the view calls. Without it, the view only shows.
    accountId: uuid('account_id').references(() => pluginAccounts.id, { onDelete: 'set null' }),
    input: jsonb('input').$type<Record<string, unknown>>().notNull(),
    result: jsonb('result').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('plugin_views_message_idx').on(table.messageId), index('plugin_views_page_idx').on(table.pageId)],
);

// An account of a server: a label the person types (empty while it is the only one) and the key header sent with
// its calls (sealed; null for a server without a key). A server has at least one.
export const pluginAccounts = pgTable(
  'plugin_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pluginId: uuid('plugin_id')
      .notNull()
      .references(() => plugins.id, { onDelete: 'cascade' }),
    label: text('label').notNull().default(''),
    installationOnly: boolean('installation_only').notNull().default(false),
    headers: text('headers'),
    // An account the person signed in to instead (sealed: the client, its tokens and when they expire). `needsSignIn`:
    // a refresh failed, so the person must sign in again; or the server refused the key, so it needs a new one.
    signIn: text('sign_in'),
    needsSignIn: boolean('needs_sign_in').notNull().default(false),
    // When the person was told of that in a chat: once, until the account works again.
    toldAt: timestamp('told_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('plugin_accounts_plugin_label_idx').on(table.pluginId, table.label),
    uniqueIndex('plugin_accounts_plugin_id_idx').on(table.pluginId, table.id),
    uniqueIndex('plugin_accounts_installation_idx').on(table.pluginId).where(sql`${table.installationOnly}`),
    check(
      'plugin_accounts_installation_no_credentials',
      sql`not ${table.installationOnly} or (${table.headers} is null and ${table.signIn} is null)`,
    ),
  ],
);

export const speechPolicy = pgTable('speech_policy', {
  id: integer('id').primaryKey().default(1),
  version: uuid('version').notNull(),
  enabled: boolean('enabled').notNull(),
  model: jsonb('model').$type<SpeechModel>(),
  minutes: integer('minutes').notNull(),
});

// This table and the result outbox are excluded from database backups.
export const speechGrants = pgTable('speech_grants', {
  account: uuid('account')
    .primaryKey()
    .references(() => pluginAccounts.id, { onDelete: 'cascade' }),
  owner: text('owner').notNull(),
  installation: uuid('installation')
    .notNull()
    .references(() => managedPlugins.id, { onDelete: 'cascade' }),
  version: uuid('version').notNull(),
  generation: uuid('generation').notNull(),
  selection: jsonb('selection').$type<SpeechSelection>().notNull(),
  since: timestamp('since', { withTimezone: true }).notNull(),
  credential: text('credential').notNull(),
  revoking: boolean('revoking').notNull().default(false),
});
// Retain the accounting record after unlink, without a recording or transcript.
export const speechJobs = pgTable(
  'speech_jobs',
  {
    key: text('key').primaryKey(),
    account: uuid('account').notNull(),
    generation: uuid('generation').notNull(),
    owner: text('owner').notNull(),
    installation: uuid('installation').notNull(),
    model: text('model').notNull(),
    month: text('month').notNull(),
    durationMs: integer('duration_ms').notNull(),
    state: text('state', { enum: ['dispatching', 'ready', 'done', 'uncertain', 'cancelled'] }).notNull(),
    started: timestamp('started', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('speech_jobs_month_idx').on(t.month)],
);
export const speechOutbox = pgTable('speech_outbox', {
  key: text('key')
    .primaryKey()
    .references(() => speechJobs.key, { onDelete: 'cascade' }),
  account: uuid('account')
    .notNull()
    .references(() => speechGrants.account, { onDelete: 'cascade' }),
  sealed: text('sealed').notNull(),
});

// A sign-in to a server on its way, for ten minutes: its id is the `state` the service sends back, so the return
// finds it without the person's session (they may come back on another address). Sealed: the client, the PKCE
// verifier and the discovery of the start; then the tokens, until a server or an account takes them.
export const pluginSignIns = pgTable('plugin_sign_ins', {
  id: uuid('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  address: text('address').notNull(),
  redirectUrl: text('redirect_url').notNull(),
  flow: text('flow').notNull(),
  tokens: text('tokens'),
  error: text('error'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

// What a call of a tool on an account does: runs without asking, or is not allowed. Without a row: asks on the card.
export const pluginToolRules = pgTable(
  'plugin_tool_rules',
  {
    toolId: uuid('tool_id')
      .notNull()
      .references(() => pluginTools.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => pluginAccounts.id, { onDelete: 'cascade' }),
    rule: text('rule', { enum: ['ask', 'allow', 'block'] }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.toolId, table.accountId] })],
);

// The plugins an assistant uses.
export const assistantPlugins = pgTable(
  'assistant_plugins',
  {
    managedSkills: jsonb('managed_skills').$type<string[]>().notNull().default([]),
    assistantId: uuid('assistant_id')
      .notNull()
      .references(() => assistants.id, { onDelete: 'cascade' }),
    pluginId: uuid('plugin_id')
      .notNull()
      .references(() => plugins.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.assistantId, table.pluginId] }),
    index('assistant_plugins_plugin_idx').on(table.pluginId),
  ],
);

// Only accounts explicitly given to an assistant. Both references must name the same plugin.
export const assistantPluginAccounts = pgTable(
  'assistant_plugin_accounts',
  {
    assistantId: uuid('assistant_id').notNull(),
    pluginId: uuid('plugin_id').notNull(),
    accountId: uuid('account_id').notNull(),
    restrictions: jsonb('restrictions').$type<Record<string, 'ask' | 'block'>>().notNull().default({}),
  },
  (t) => [
    primaryKey({ columns: [t.assistantId, t.pluginId, t.accountId], name: 'assistant_plugin_accounts_pk' }),
    foreignKey({
      name: 'grant_assignment_fk',
      columns: [t.assistantId, t.pluginId],
      foreignColumns: [assistantPlugins.assistantId, assistantPlugins.pluginId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'grant_account_fk',
      columns: [t.pluginId, t.accountId],
      foreignColumns: [pluginAccounts.pluginId, pluginAccounts.id],
    }).onDelete('cascade'),
  ],
);

// Only administrator settings use a catalog ID. Personal settings follow the
// installation, linked account or assignment (independent of its account grants).
export const pluginConfiguration = pgTable(
  'plugin_configuration',
  {
    version: text('version').primaryKey(),
    image: text('image').notNull(),
    plugin: text('plugin'),
    installation: uuid('installation').references(() => managedPlugins.id, { onDelete: 'cascade' }),
    account: uuid('account'),
    assistant: uuid('assistant'),
    values: jsonb('values').$type<ConfigurationValues>().notNull(),
  },
  (t) => [
    unique('plugin_configuration_target')
      .on(t.installation, t.account, t.assistant, t.plugin, t.image)
      .nullsNotDistinct(),
    check(
      'plugin_configuration_scope',
      sql`num_nonnulls(${t.plugin}, ${t.installation}) = 1
      and num_nonnulls(${t.plugin}, ${t.account}, ${t.assistant}) <= 1`,
    ),
    foreignKey({
      name: 'configuration_assignment_fk',
      columns: [t.assistant, t.installation],
      foreignColumns: [assistantPlugins.assistantId, assistantPlugins.pluginId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'configuration_account_fk',
      columns: [t.installation, t.account],
      foreignColumns: [pluginAccounts.pluginId, pluginAccounts.id],
    }).onDelete('cascade'),
  ],
);

// A plugin suggested for an assistant, and the person's answer. `key`: the catalog's id, or the id of a plugin the person
// added from elsewhere. One on a card of a reply names that reply and its call (a recovered reply calls again); one
// ignored on the settings page names none. The reply's id is no reference, as an ignored one stays when its message goes.
export const pluginSuggestions = pgTable(
  'plugin_suggestions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assistantId: uuid('assistant_id')
      .notNull()
      .references(() => assistants.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    status: text('status', { enum: ['waiting', 'enabled', 'ignored'] })
      .notNull()
      .default('waiting'),
    replyId: uuid('reply_id'),
    workflowId: text('workflow_id'),
    callId: text('call_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('plugin_suggestions_call_idx').on(table.replyId, table.workflowId, table.callId),
    index('plugin_suggestions_assistant_idx').on(table.assistantId, table.status),
  ],
);

// A skill the assistant wrote on a card of a reply, and the person's answer. `skill`: as the card shows it; `changes`: the
// plugin whose skill it changes, and that skill as it was. `pluginId`: the plugin it was saved as.
export const skillSuggestions = pgTable(
  'skill_suggestions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assistantId: uuid('assistant_id')
      .notNull()
      .references(() => assistants.id, { onDelete: 'cascade' }),
    replyId: uuid('reply_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    workflowId: text('workflow_id').notNull(),
    callId: text('call_id').notNull(),
    skill: jsonb('skill').$type<SkillDraft>().notNull(),
    changes: jsonb('changes').$type<{ pluginId: string; before: SkillDraft }>(),
    status: text('status', { enum: ['waiting', 'saved', 'dismissed', 'replaced'] })
      .notNull()
      .default('waiting'),
    pluginId: uuid('plugin_id').references(() => plugins.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('skill_suggestions_reply_idx').on(table.replyId),
    index('skill_suggestions_assistant_idx').on(table.assistantId, table.status),
    index('skill_suggestions_plugin_idx').on(table.pluginId),
  ],
);
