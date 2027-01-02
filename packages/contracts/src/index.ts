import { problem, type Said } from '@app/text';
import { z } from 'zod';
import type { ApprovalMode } from './approvals';
import type { LastMessage, ReadMark, ReplyMark } from './chat';
import { LANGUAGE_CODES, type Language } from './languages';
import { type ModelRef, ModelRefSchema, type ReasoningEffort } from './models';
import type { PluginSuggestion } from './plugins';

// The API between Yana Server and its apps.

export const SETUP_STEPS = [
  'welcome',
  'account',
  'security',
  'server',
  'ai',
  'memory',
  'search',
  'remote',
  'review',
] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

// The steps whose outcome is kept. The other steps are passed through only.
export const TRACKED_STEPS = ['server', 'ai', 'memory', 'search', 'remote'] as const;
export type TrackedStep = (typeof TRACKED_STEPS)[number];
// Steps that can be left for later.
export const OPTIONAL_STEPS = ['ai', 'memory', 'search', 'remote'] as const;
export type OptionalStep = (typeof OPTIONAL_STEPS)[number];
export type StepState = 'pending' | 'done' | 'later';

export type SetupStatus = {
  // needs-admin: nobody has an account yet; in-progress: the admin exists and setup is not finished.
  state: 'needs-admin' | 'in-progress' | 'finished';
  serverName: string;
};

export type SetupProgress = {
  steps: Record<TrackedStep, StepState>;
  finished: boolean;
  serverName: string;
  publicUrl: string;
  backupDir: string;
  timeZone: string;
  // Whether the server sends anonymous analytics.
  analytics: boolean;
};

export type CheckStatus = 'passed' | 'failed' | 'warning';
export type SystemCheck = { id: string; label: string; status: CheckStatus; required: boolean; detail: string };

export const ServerBasicsSchema = z.object({
  name: z.string().trim().min(1, problem('validation.enterName')).max(80),
  timeZone: z.string().refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, problem('validation.chooseTimeZone')),
});
export type ServerBasics = z.output<typeof ServerBasicsSchema>;
// The setup's first step: it also asks about anonymous analytics. Left out: unchanged.
export const SetupServerSchema = ServerBasicsSchema.extend({ analytics: z.boolean().optional() });
export type SetupServer = z.output<typeof SetupServerSchema>;

export const LaterSchema = z.object({ step: z.enum(OPTIONAL_STEPS) });

// AI connections

export type ProviderKind = 'api_key' | 'server' | 'subscription';
// `keyUrl`: the provider's page where a person gets an API key.
export type Provider = { id: string; label: string; kind: ProviderKind; keyUrl?: string };

// `efforts`: the reasoning effort levels the model accepts; empty when it has no effort setting.
export type Model = { id: string; name: string; contextWindow: number | null; efforts: ReasoningEffort[] };
export type Connection = {
  id: string;
  provider: string;
  providerLabel: string;
  label: string;
  baseUrl: string | null;
  // Whether the admin has it on: one that is off is used for nothing.
  enabled: boolean;
  // The chat models that are offered, and those that the admin turned off.
  models: Model[];
  disabledModels: Model[];
  embeddingModels: Model[];
  transcriptionModels: Model[];
  imageModels: Model[];
  videoModels: Model[];
  // Whether the provider can read text aloud.
  speech: boolean;
};

// The admin turns a whole connection on or off for everyone.
export const ConnectionSwitchSchema = z.object({ enabled: z.boolean() });
// The admin turns a chat model on or off for everyone.
export const ModelSwitchSchema = z.object({ model: z.string().min(1).max(300), enabled: z.boolean() });

// The context window of a model of the person's own server, as the admin enters it; null goes back to the server's own
// figure or Yana's default.
export const ModelWindowSchema = z.object({
  model: z.string().min(1).max(300),
  tokens: z.number().int().min(1024, problem('validation.fewTokens')).max(10_000_000).nullable(),
});

export const AddConnectionSchema = z.object({
  provider: z.string().min(1),
  label: z.string().trim().max(80).optional(),
  apiKey: z.string().trim().max(4000).optional(),
  baseUrl: z.url().optional(),
});
export type AddConnection = z.output<typeof AddConnectionSchema>;
export const ReplaceKeySchema = AddConnectionSchema.pick({ apiKey: true }).required();

export const DictationSchema = z.discriminatedUnion('kind', [
  // The phone's or the browser's own speech recognition.
  z.object({ kind: z.literal('device') }),
  z.object({ kind: z.literal('model'), model: ModelRefSchema }),
]);
// A voice that reads replies aloud. `provider`: the provider of the connection it belongs to, or `device` for a voice
// of the phone or computer, which `id` names (its voiceURI). `name` is what the pickers show.
export const VoiceChoiceSchema = z.object({
  provider: z.string().min(1).max(50),
  id: z.string().min(1).max(300),
  name: z.string().max(300),
});
export type VoiceChoice = z.output<typeof VoiceChoiceSchema>;
// A voice in a list to choose from. `description`: a few words of the provider's about the voice, or ''.
export type Voice = { id: string; name: string; description: string };

// `voice`: the default voice; null or left out: the voice's own standard one.
export const ReadAloudSchema = z.discriminatedUnion('kind', [
  // The first connection that can read aloud.
  z.object({ kind: z.literal('automatic'), voice: VoiceChoiceSchema.nullable().optional() }),
  z.object({ kind: z.literal('off') }),
  z.object({ kind: z.literal('connection'), connectionId: z.uuid(), voice: VoiceChoiceSchema.nullable().optional() }),
  // The phone's or the computer's own voices, read by the browser.
  z.object({ kind: z.literal('device'), voice: VoiceChoiceSchema.nullable().optional() }),
]);

// The model that makes the pictures, or the videos, that people ask for.
export const MakerSchema = z.discriminatedUnion('kind', [
  // The first connection that has one.
  z.object({ kind: z.literal('automatic') }),
  z.object({ kind: z.literal('off') }),
  z.object({ kind: z.literal('model'), model: ModelRefSchema }),
]);

export const AiDefaultsSchema = z.object({
  assistantModel: ModelRefSchema,
  // null: the assistant model.
  backgroundModel: ModelRefSchema.nullable(),
  // null: Recommended, the first trusted model that the server's connections offer.
  judgeModel: ModelRefSchema.nullable(),
  dictation: DictationSchema,
  readAloud: ReadAloudSchema,
  pictures: MakerSchema.default({ kind: 'automatic' }),
  videos: MakerSchema.default({ kind: 'automatic' }),
});
export type AiDefaults = z.output<typeof AiDefaultsSchema>;
export type AiDefaultsView = {
  defaults: AiDefaults | null;
  // What Recommended means now, or null when no trusted model is offered.
  recommendedJudge: ModelRef | null;
};

// The admin's sample of a connection's voice. `voice`: a voice id of that connection; null or left out: its standard one.
export const VoiceSampleSchema = z.object({
  connectionId: z.uuid().nullable(),
  voice: z.string().min(1).max(300).nullable().optional(),
});

export type ModelTestResult = { ok: true; reply: string; toolUse: boolean; ms: number } | ({ ok: false } & Said);

export type ChatGptStart = { attemptId: string; authorizeUrl: string; redirectUri: string };
export const ChatGptFinishSchema = z.object({ attemptId: z.string().min(1), pastedUrl: z.string().min(1).max(4000) });
export type CopilotStart = { attemptId: string; userCode: string; verificationUri: string; expiresAt: string };
export type CopilotPoll =
  | { status: 'pending'; intervalMs: number }
  | { status: 'approved'; connection: Connection }
  | ({ status: 'failed' } & Said);

// Memory

export const MemorySettingsSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('off') }),
  z.object({ mode: z.literal('basic') }),
  z.object({ mode: z.literal('advanced'), memoryModel: ModelRefSchema, embeddingModel: ModelRefSchema }),
]);
export type MemorySettingsInput = z.output<typeof MemorySettingsSchema>;
export type MemorySettings =
  | { mode: 'off' | 'basic' }
  | { mode: 'advanced'; memoryModel: ModelRef; embeddingModel: ModelRef };

// Web search

export type SearchEngine = { id: string; label: string; needsKey: boolean; needsUrl: boolean; keyUrl?: string };
export const SearchSettingsInputSchema = z.object({
  engine: z.string().min(1),
  backupEngine: z.string().min(1).nullable(),
  searxngUrl: z.url().nullable(),
  // Keys typed now; an engine left out keeps its saved key.
  keys: z.record(z.string(), z.string().trim().max(1000)),
  useModelSearch: z.boolean(),
});
export type SearchSettingsInput = z.output<typeof SearchSettingsInputSchema>;
export type SearchSettingsView = {
  engines: SearchEngine[];
  settings: {
    engine: string;
    backupEngine: string | null;
    searxngUrl: string | null;
    useModelSearch: boolean;
    savedKeys: string[];
  } | null;
};
export type SearchTestResult =
  | { ok: true; engine: string; usedBackup: boolean; count: number }
  | ({ ok: false } & Said);

// Access from anywhere

export type CloudUsage = { usedBytes: number; limitBytes: number; resetAt: string; paused: boolean };
export type RemoteState = {
  mode: 'local' | 'cloud' | 'custom';
  localUrl: string;
  customUrl: string | null;
  serverName: string;
  // The Yana Cloud account page.
  manageUrl: string;
  // A link waiting for approval on Yana Cloud.
  link: null | { userCode: string; verificationUrl: string; expiresAt: string; pollAfterMs: number };
  // This server's Yana Cloud link, kept while another way is in use.
  cloud: null | {
    publicUrl: string;
    // connected: the tunnel is up; off: remote access is turned off; paused: the month's allowance is used up.
    // suspended: the Cloud account is turned off, but the address is still linked.
    status: 'connected' | 'connecting' | 'off' | 'paused' | 'suspended';
    usage: CloudUsage | null;
  };
  // The apps go straight to the server on its own network, while it uses Yana Cloud.
  direct: boolean;
};
export const CloudEnabledSchema = z.object({ enabled: z.boolean() });
export const RemoteDirectSchema = z.object({ direct: z.boolean() });
export const CloudLinkCancelSchema = z.object({ userCode: z.string().min(1) });
export const RemoteModeSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('local') }),
  z.object({ mode: z.literal('custom'), customUrl: z.url() }),
]);
// GET /api/direct: the server's address on its own network, SHA-256 of its public key (SPKI, hex), and the token that
// stands for the session there. No address: the direct way is off.
export type DirectAccess = { url: null } | { url: string; key: string; token: string; expiresAt: string };

// The first assistant

export const PERSONALITIES = ['warm', 'calm', 'playful', 'direct', 'thoughtful'] as const;
export type Personality = (typeof PERSONALITIES)[number];

export const KITE_SHAPES = ['diamond', 'delta', 'rokkaku', 'sled', 'round', 'edo'] as const;
export const KITE_COLOURS = ['saffron', 'red', 'meadow', 'sky', 'rose', 'cloud'] as const;
// The brand's assistant kites: every shape in every colour, except the saffron and red diamonds of the logo.
export const KITES = KITE_SHAPES.flatMap((shape) =>
  KITE_COLOURS.filter((colour) => !(shape === 'diamond' && (colour === 'saffron' || colour === 'red'))).map(
    (colour) => `${shape}-${colour}`,
  ),
);

// The brand book's Default kite rule: 32-bit FNV-1a of the id's UTF-8 bytes, modulo the number of kites.
export function defaultKite(id: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(id)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return KITES[hash % KITES.length] ?? 'delta-sky';
}

// A photo is a small square image, resized in the browser, as a data address.
const PhotoSchema = z
  .string()
  .max(400_000)
  .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, problem('validation.chooseImage'));

export const FirstAssistantSchema = z.object({
  name: z.string().trim().min(1, problem('validation.enterName')).max(80),
  personality: z.enum(PERSONALITIES).nullable(),
  // null: chosen from the assistant's id.
  kite: z
    .string()
    .refine((value) => KITES.includes(value), problem('validation.chooseKite'))
    .nullable(),
  instructions: z.string().trim().max(20000),
  about: z.string().trim().max(1000),
  // Shown instead of the kite. Left out: none, or as it is.
  photo: PhotoSchema.nullable().optional(),
});
export type FirstAssistant = z.output<typeof FirstAssistantSchema>;
// What the last page of the setup shows of it.
export type FirstAssistantView = { id: string; name: string; kite: string; photo: string | null };

// Writing help for an assistant's instructions (`write`) and its About (`about`), with `suggest` also the plugins that
// would help it; or those alone (`plugins`). `assistantId`: the assistant, once it is made.
export const AssistantDraftInputSchema = z.object({
  mode: z.enum(['write', 'about', 'plugins']),
  suggest: z.boolean().optional(),
  assistantId: z.uuid().optional(),
  goal: z.string().trim().min(1).max(20000),
  name: z.string().trim().max(80).optional(),
  personality: z.enum(PERSONALITIES).nullable().optional(),
  answers: z
    .array(z.object({ question: z.string().max(300), answer: z.string().max(2000) }))
    .max(2)
    .optional(),
});
export type AssistantDraftInput = z.output<typeof AssistantDraftInputSchema>;
// An idea for a first message to an assistant: `text` goes in the message box.
export type FirstIdea = { title: string; hint: string; text: string };
export type DraftIdea = { label: string; line: string };
export type AssistantDraft = {
  instructions: string;
  ideas: DraftIdea[];
  // `suggested`: the option that the instructions are written with, or -1.
  questions: { question: string; options: DraftIdea[]; suggested: number }[];
  // `fix.label` empty: no fix. `fix.replaces` empty: the line is added.
  tips: { text: string; fix: { label: string; line: string; replaces: string } }[];
  about: string;
  plugins: PluginSuggestion[];
};

// The app

export type SpaceView = {
  id: string;
  name: string;
  photo: string | null;
  timeZone: string | null;
  mainAssistantId: string | null;
};
export type ReadAloudView = {
  mode: 'off' | 'device' | 'server';
  // The provider of the server's voice connection; null for off and device.
  provider: string | null;
  voice: VoiceChoice | null;
};
// The voices a person can choose for an assistant, from the server's voice connection. Empty for off and device: the
// page lists the device's own voices.
export type VoiceList = ReadAloudView & { voices: Voice[] };
// A recording's words; '' when nobody speaks in it.
export type Dictated = { text: string };
// A short sample: `voice` null is the default voice.
export const VoiceSampleRequestSchema = z.object({ voice: VoiceChoiceSchema.nullable() });

// How many open pieces of work an assistant has, and how many of its routines need attention, for its tabs.
export type AssistantCounts = { openWork: number; routineProblems: number };

export type AssistantView = {
  id: string;
  spaceId: string;
  name: string;
  personality: Personality | null;
  // The chosen kite, or the one its id gives.
  kite: string;
  // Shown instead of the kite when there is one.
  photo: string | null;
  // The voice that reads its replies; null: the default voice.
  voice: VoiceChoice | null;
  about: string;
  isMain: boolean;
  // Its chat, null until it is first opened; the newest reply in it, and the reply the person has seen last.
  chatId: string | null;
  deletedThrough?: number;
  newest: ReplyMark | null;
  // A reminder can arrive while an earlier reply is still streaming. Reading one does not read the other.
  routineSeq?: number;
  read: ReadMark;
  last?: LastMessage;
  // Its computer is in Problem.
  computerProblem?: true;
  // A run of one of its routines waits for the person's answer on a card in its chat.
  routineAsks?: true;
  // It has a computer of its own on this server (its owner can open its screen).
  computerOn?: true;
};
export type Me = {
  user: {
    id: string;
    name: string;
    email: string;
    role: 'admin' | 'user';
    timeZone: string | null;
    // null: not known yet; the app saves the device's at the first use.
    language: Language | null;
    look: Look;
    // On a computer: Enter sends a message, or makes a new line and sends with Ctrl or Cmd.
    enterSends: boolean;
    photo: string | null;
    twoFactorEnabled: boolean;
    // The notifications the person turned off.
    notificationsOff: NotificationKind[];
    approvalMode: ApprovalMode;
  };
  serverName: string;
  serverTimeZone: string;
  mfaRequired: boolean;
  setupFinished: boolean;
  // The server's memory: with Off, the assistants keep no notes and their Memory pages are hidden.
  memoryMode: 'off' | 'basic' | 'advanced';
  // False when the admin turned ideas off for this server: the Ideas page is hidden.
  ideas: boolean;
  // How replies are read aloud: not at all, by the device, or by the server's voice connection; with the default voice.
  readAloud: ReadAloudView;
  // The name of the server's model that turns speech into text; null when the phone does it itself.
  dictation: string | null;
  // The outside AI companies that this server uses, and the ones the person allowed. The phone app asks before the first
  // message to one, as Apple wants (App Review Guidelines, 5.1.2(i)).
  ai: { companies: string[]; allowed: string[] };
  spaces: SpaceView[];
};

// Yana's looks (`looks` in packages/design); the first is the one of a new account.
export const LOOKS = ['navy', 'sky', 'saffron'] as const;
export type Look = (typeof LOOKS)[number];

const timeZoneSchema = z.string().refine((value) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}, problem('validation.chooseTimeZone'));

const languageSchema = z.enum(LANGUAGE_CODES, problem('validation.chooseLanguage'));

export const ProfileSchema = z.object({
  name: z.string().trim().min(1, problem('validation.enterYourName')).max(80),
  // null: the server's time zone.
  timeZone: timeZoneSchema.nullable(),
  // null removes the photo; left out, it stays as it is.
  photo: PhotoSchema.nullable().optional(),
  // Left out, they stay as they are.
  language: languageSchema.optional(),
  look: z.enum(LOOKS).optional(),
  enterSends: z.boolean().optional(),
});
// The device's language at the first use, kept only while the account has none.
export const FirstLanguageSchema = z.object({ language: languageSchema });
// What Yana notifies a person about: a reply finished, an assistant needs them, it could not finish, it goes on
// only when they write, a reminder arrived, or a routine's task has something to report.
export const NOTIFICATION_KINDS = [
  'replied',
  'needs-you',
  'couldnt-finish',
  'waiting',
  'reminder',
  'result',
  'ideas',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
export const NotificationsSchema = z.object({
  off: z.array(z.enum(NOTIFICATION_KINDS)).max(NOTIFICATION_KINDS.length),
});
// The companies that the person was shown and allowed; none takes it back.
export const AiAllowedSchema = z.object({ companies: z.array(z.string().min(1).max(253)).max(50) });
export const AboutYouSchema = z.object({
  aboutYou: z.string().max(8000),
  // The text the person's edit started from: a save that names it is refused (409) when About you changed meanwhile, as
  // when a suggestion was added, so that it never erases a line.
  before: z.string().max(8000).optional(),
});

export const NewSpaceSchema = z.object({
  name: z.string().trim().min(1, problem('validation.enterName')).max(60),
  assistantName: z.string().trim().min(1, problem('validation.nameAssistant')).max(80),
});
export const SpaceUpdateSchema = z.object({
  name: z.string().trim().min(1, problem('validation.enterName')).max(60),
  photo: PhotoSchema.nullable(),
  timeZone: timeZoneSchema.nullable(),
});

export type Person = {
  id: string;
  name: string;
  email: string;
  photo: string | null;
  role: 'admin' | 'user';
  twoFactorEnabled: boolean;
  createdAt: string;
};
export const NewPersonSchema = z.object({
  name: z.string().trim().min(1, problem('validation.enterName')).max(80),
  email: z.email(problem('validation.enterEmail')).max(254),
  password: z.string().min(8, problem('validation.shortPassword')).max(128),
});
export const PersonUpdateSchema = z.object({
  name: z.string().trim().min(1, problem('validation.enterName')).max(80),
  email: z.email(problem('validation.enterEmail')).max(254),
});
export const PasswordSchema = z.object({ password: z.string().min(8, problem('validation.shortPassword')).max(128) });

export const ServerDetailsSchema = ServerBasicsSchema.extend({ mfaRequired: z.boolean() });
export type ServerDetails = z.output<typeof ServerDetailsSchema>;

// Assistant effort: how much work an assistant may do for one reply before it stops and offers Keep going.

export const EFFORT_LEVELS = ['quick', 'balanced', 'thorough'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];
export const EFFORT_FIELDS = {
  turns: { label: 'Turns per reply', min: 2, max: 100 },
  computerTurns: { label: 'Turns when using the computer', min: 2, max: 300 },
  callsPerTurn: { label: 'Tool calls per turn', min: 1, max: 10 },
  routineTurns: { label: 'Turns per routine run', min: 2, max: 100 },
  stuckRepeats: { label: 'Stop after the same action repeats', min: 2, max: 20 },
  stuckFailedTurns: { label: 'Stop after failed turns in a row', min: 2, max: 20 },
} as const;
export type EffortField = keyof typeof EFFORT_FIELDS;
export type EffortLimits = Record<EffortField, number>;
export const YANA_EFFORT: Record<EffortLevel, EffortLimits> = {
  quick: { turns: 8, computerTurns: 40, callsPerTurn: 5, routineTurns: 8, stuckRepeats: 3, stuckFailedTurns: 3 },
  balanced: { turns: 16, computerTurns: 80, callsPerTurn: 5, routineTurns: 12, stuckRepeats: 3, stuckFailedTurns: 3 },
  thorough: { turns: 30, computerTurns: 150, callsPerTurn: 8, routineTurns: 16, stuckRepeats: 4, stuckFailedTurns: 4 },
};

const limitSchema = (field: EffortField) =>
  z.number().int().min(EFFORT_FIELDS[field].min).max(EFFORT_FIELDS[field].max);
const LimitsSchema = z.object(
  Object.fromEntries(Object.keys(EFFORT_FIELDS).map((field) => [field, limitSchema(field as EffortField)])) as Record<
    EffortField,
    z.ZodNumber
  >,
);
export const EffortSettingsSchema = z
  .object({
    defaultLevel: z.enum(EFFORT_LEVELS),
    highestLevel: z.enum(EFFORT_LEVELS),
    levels: z.object({ quick: LimitsSchema, balanced: LimitsSchema, thorough: LimitsSchema }),
  })
  .refine(
    (value) => EFFORT_LEVELS.indexOf(value.defaultLevel) <= EFFORT_LEVELS.indexOf(value.highestLevel),
    problem('validation.defaultAboveHighest'),
  );
export type EffortSettings = z.output<typeof EffortSettingsSchema>;

export const CHAT_SEARCH_MODES = ['off', 'keyword', 'semantic'] as const;
export type ChatSearchMode = (typeof CHAT_SEARCH_MODES)[number];

// An assistant's settings. Each field sent is changed; the others stay as they are.
// photo null: the kite shows again. model, backgroundModel and effortLevel null: the server's default.
export const AssistantUpdateSchema = FirstAssistantSchema.omit({ photo: true })
  .extend({
    photo: PhotoSchema.nullable(),
    model: ModelRefSchema.nullable(),
    backgroundModel: ModelRefSchema.nullable(),
    effortLevel: z.enum(EFFORT_LEVELS).nullable(),
    chatSearch: z.enum(CHAT_SEARCH_MODES),
    // null: the default voice.
    voice: VoiceChoiceSchema.nullable(),
    // Whether it writes a short description of each new file.
    describeFiles: z.boolean(),
    // Whether Yana and the assistant suggest plugins for it.
    suggestions: z.boolean(),
    // Whether it has a computer of its own.
    computer: z.boolean(),
    // Its computer's size; null: the server's default.
    computerSize: z.enum(['small', 'standard', 'large', 'custom']).nullable(),
    // Whether its computer stays awake.
    alwaysOn: z.boolean(),
  })
  .partial();
export type AssistantUpdate = z.output<typeof AssistantUpdateSchema>;

// One assistant with what only its settings show.
export type AssistantDetail = AssistantView & {
  instructions: string;
  model: ModelRef | null;
  backgroundModel: ModelRef | null;
  effortLevel: EffortLevel | null;
  chatSearch: ChatSearchMode;
  // Whether it writes a short description of each new file (Files, "Describe new files").
  describeFiles?: boolean;
  // Whether Yana and the assistant suggest plugins for it (its Plugins page, "Suggestions").
  suggestions?: boolean;
  // Whether it has a computer of its own.
  computer: boolean;
  // Its computer's size; null: the server's default.
  computerSize: ComputerSize | null;
  // Whether its computer stays awake when it is not used.
  alwaysOn: boolean;
};

// What a person can choose for an assistant: the connections' models, without the connections' details, and what
// the server's defaults are now.
export type ModelChoices = {
  semanticChatSearch: boolean;
  connections: { id: string; label: string; models: Model[] }[];
  defaults: {
    model: ModelRef | null;
    // null: the assistant model.
    backgroundModel: ModelRef | null;
    effortLevel: EffortLevel;
    highestLevel: EffortLevel;
  };
};

// Computer settings for every computer on the server.

export const COMPUTER_SIZES = {
  small: { cpus: 1, memoryGb: 2 },
  standard: { cpus: 2, memoryGb: 4 },
  large: { cpus: 4, memoryGb: 8 },
} as const;
export type ComputerSize = keyof typeof COMPUTER_SIZES | 'custom';
export const ComputerSettingsSchema = z.object({
  size: z.enum(['small', 'standard', 'large', 'custom']),
  custom: z
    .object({
      cpus: z.number().int().min(1).max(16),
      memoryGb: z.number().min(2).max(64).multipleOf(0.5),
    })
    .nullable(),
  sleepAfterMinutes: z.number().int().min(5).max(60),
});
export type ComputerSettings = z.output<typeof ComputerSettingsSchema>;
// Why computers reach the server's private network: chosen, or the server cannot keep them off it (Docker without root,
// Docker Desktop, Docker with nftables, no iptables or systemd), or setting the rules failed.
export const COMPUTER_NETWORK_REASONS = ['chosen', 'rootless', 'desktop', 'nftables', 'system', 'failed'] as const;
export type ComputerNetworkReason = (typeof COMPUTER_NETWORK_REASONS)[number];
export type ComputerSettingsView = ComputerSettings & {
  // What computers reach; set on the server only (scripts/restrict-computers.sh). Null: computers are off here.
  network: { mode: 'open' | 'restricted'; reason: ComputerNetworkReason | null } | null;
  // What this server has, so that a size that does not fit can be refused.
  machine: { cpus: number; memoryGb: number };
};
export const DEFAULT_COMPUTER_SETTINGS: ComputerSettings = {
  size: 'standard',
  custom: null,
  sleepAfterMinutes: 10,
};

// An assistant's computer, as its settings show it.
// state: none (not made yet), starting, ready, asleep, problem (`problem` says why), off (computers are off on this
// server; `off` says why).
export const COMPUTER_STATES = ['none', 'starting', 'ready', 'asleep', 'problem', 'off'] as const;
export type ComputerState = (typeof COMPUTER_STATES)[number];
export type ComputerOffReason = 'not-set-up' | 'unreachable' | 'docker' | 'image';
export type ComputerView = {
  // The assistant's switch: whether it has a computer.
  enabled: boolean;
  state: ComputerState;
  problem: string | null;
  // The key of `problem`, when it is a common one.
  problemKey?: string;
  off: ComputerOffReason | null;
  // Background jobs that run on it now: Stop, Restart and Rebuild end them.
  jobs?: number;
  // The sizes this assistant may choose, with the server's default, and what fits this server.
  sizes?: ComputerSizeChoices;
};

// The apps of a computer's desktop that the person opens from the computer window while in control.
export const COMPUTER_APPS = ['browser', 'files', 'editor', 'terminal'] as const;
export type ComputerApp = (typeof COMPUTER_APPS)[number];

// The newest files on an assistant's computer: its home and the space's shared folder.
export type ComputerFile = {
  path: string;
  size: number;
  // When it last changed or came there, in milliseconds.
  changed: number;
};
// `partial`: there were too many folders to look in all of them.
export type ComputerFiles = { files: ComputerFile[]; partial: boolean };
// `same`: Files had it already.
export type ComputerFileSaved = { name: string; result: 'saved' | 'same' };

export type ComputerSizeChoices = {
  default: ComputerSize;
  // The default's CPUs and memory (the admin's Custom size too).
  defaultSpec: { cpus: number; memoryGb: number };
  // Small, Standard and Large, with their CPUs and memory.
  sizes: { size: ComputerSize; cpus: number; memoryGb: number; fits: boolean }[];
};

// Help me write About you: up to ten questions, then a draft.

export const ABOUT_YOU_MAX = 8000;
export const AboutYouHelpSchema = z.object({
  notes: z.string().max(ABOUT_YOU_MAX),
  answers: z
    .array(
      z.union([
        z.object({ question: z.string().min(1).max(500), answer: z.string().trim().min(1).max(2000) }),
        z.object({ question: z.string().min(1).max(500), skipped: z.literal(true) }),
      ]),
    )
    .max(10),
  finish: z.boolean(),
  // For a space's About you: the space it is for.
  spaceId: z.uuid().optional(),
});
export type AboutYouHelpInput = z.output<typeof AboutYouHelpSchema>;
export type AboutYouHelpStep = { kind: 'question'; question: string } | { kind: 'draft'; content: string };

export * from './about';
export * from './analytics';
export * from './approvals';
export * from './backups';
export * from './chat';
export {
  type ConfigurationField,
  type ConfigurationFields,
  ConfigurationSaveSchema,
  type ConfigurationScope,
  type ConfigurationValue,
  type ConfigurationValues,
  type ConfigurationView,
  type Localized,
  validConfiguration,
} from './configuration';
export * from './corner-cards';
export * from './debug-report';
export * from './files';
export * from './host-services';
export * from './ideas';
export * from './languages';
export * from './models';
export * from './payments';
export * from './phones';
export * from './places';
export * from './plugins';
export * from './project';
export * from './questions';
export * from './routines';
export * from './secret-like';
// The assistant chat
export * from './sign-ins';
export * from './skill-file';
export * from './speech';
export * from './status';
export * from './updates';
export * from './usage';
export * from './vault';
export * from './vault-import';
export * from './watch';
