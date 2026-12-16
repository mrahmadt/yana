import { z } from 'zod';

// The API between Yana Server and its apps.

export const SETUP_STEPS = [
  'welcome',
  'checks',
  'account',
  'server',
  'ai',
  'memory',
  'search',
  'remote',
  'assistant',
  'review',
] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

// The steps whose outcome is kept. The other steps are passed through only.
export const TRACKED_STEPS = ['server', 'ai', 'memory', 'search', 'remote', 'assistant'] as const;
export type TrackedStep = (typeof TRACKED_STEPS)[number];
// Steps that can be left for later.
export const OPTIONAL_STEPS = ['ai', 'memory', 'search', 'remote', 'assistant'] as const;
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
  timeZone: string;
  mobileDownloadUrl: string;
};

export type CheckStatus = 'passed' | 'failed' | 'warning';
export type SystemCheck = { id: string; label: string; status: CheckStatus; required: boolean; detail: string };

export const ServerBasicsSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(80),
  timeZone: z.string().refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, 'Choose a time zone'),
});
export type ServerBasics = z.output<typeof ServerBasicsSchema>;

export const LaterSchema = z.object({ step: z.enum(OPTIONAL_STEPS) });

// AI connections

export type ProviderKind = 'api_key' | 'server' | 'subscription';
export type Provider = { id: string; label: string; kind: ProviderKind };
export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

// `efforts`: the reasoning effort levels the model accepts; empty when it has no effort setting.
export type Model = { id: string; name: string; contextWindow: number | null; efforts: ReasoningEffort[] };
export type Connection = {
  id: string;
  provider: string;
  providerLabel: string;
  label: string;
  baseUrl: string | null;
  models: Model[];
  embeddingModels: Model[];
  transcriptionModels: Model[];
  // Whether the provider can read text aloud.
  speech: boolean;
};

export const AddConnectionSchema = z.object({
  provider: z.string().min(1),
  label: z.string().trim().max(80).optional(),
  apiKey: z.string().trim().max(4000).optional(),
  baseUrl: z.url().optional(),
});
export type AddConnection = z.output<typeof AddConnectionSchema>;

// A model of a connection. `effort` left out or null: the provider's default.
export const ModelRefSchema = z.object({
  connectionId: z.uuid(),
  model: z.string().min(1).max(300),
  effort: z.enum(REASONING_EFFORTS).nullable().optional(),
});
export type ModelRef = z.output<typeof ModelRefSchema>;

export const DictationSchema = z.discriminatedUnion('kind', [
  // The phone's or the browser's own speech recognition.
  z.object({ kind: z.literal('device') }),
  z.object({ kind: z.literal('model'), model: ModelRefSchema }),
]);
export const ReadAloudSchema = z.discriminatedUnion('kind', [
  // The first connection that can read aloud.
  z.object({ kind: z.literal('automatic') }),
  z.object({ kind: z.literal('off') }),
  z.object({ kind: z.literal('connection'), connectionId: z.uuid() }),
]);

export const AiDefaultsSchema = z.object({
  assistantModel: ModelRefSchema,
  // null: the assistant model.
  backgroundModel: ModelRefSchema.nullable(),
  // null: Recommended, the first trusted model that the server's connections offer.
  judgeModel: ModelRefSchema.nullable(),
  dictation: DictationSchema,
  readAloud: ReadAloudSchema,
});
export type AiDefaults = z.output<typeof AiDefaultsSchema>;
export type AiDefaultsView = {
  defaults: AiDefaults | null;
  // What Recommended means now, or null when no trusted model is offered.
  recommendedJudge: ModelRef | null;
};

export const VoiceSampleSchema = z.object({ connectionId: z.uuid().nullable() });

export type ModelTestResult =
  | { ok: true; reply: string; toolUse: boolean; ms: number }
  | { ok: false; message: string };

export type ChatGptStart = { attemptId: string; authorizeUrl: string; redirectUri: string };
export const ChatGptFinishSchema = z.object({ attemptId: z.string().min(1), pastedUrl: z.string().min(1).max(4000) });
export type CopilotStart = { attemptId: string; userCode: string; verificationUri: string; expiresAt: string };
export type CopilotPoll =
  | { status: 'pending'; intervalMs: number }
  | { status: 'approved'; connection: Connection }
  | { status: 'failed'; message: string };

// Memory

export const MemorySettingsSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('off') }),
  z.object({ mode: z.literal('basic') }),
  z.object({ mode: z.literal('advanced'), memoryModel: ModelRefSchema, embeddingModel: ModelRefSchema }),
  z.object({
    mode: z.literal('mem0'),
    url: z.url(),
    // Left out to keep the saved key.
    apiKey: z.string().trim().max(1000).optional(),
    namespace: z.string().trim().min(1).max(100),
  }),
]);
export type MemorySettingsInput = z.output<typeof MemorySettingsSchema>;
export type MemorySettings =
  | { mode: 'off' | 'basic' }
  | { mode: 'advanced'; memoryModel: ModelRef; embeddingModel: ModelRef }
  | { mode: 'mem0'; url: string; namespace: string; hasKey: boolean };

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
  | { ok: false; message: string };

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
  link: null | { userCode: string; verificationUrl: string; expiresAt: string };
  // This server's Yana Cloud link, kept while another way is in use.
  cloud: null | {
    publicUrl: string;
    // connected: the tunnel is up; off: remote access is turned off; paused: the month's allowance is used up.
    status: 'connected' | 'connecting' | 'off' | 'paused';
    usage: CloudUsage | null;
  };
};
export const CloudEnabledSchema = z.object({ enabled: z.boolean() });
export const RemoteModeSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('local') }),
  z.object({ mode: z.literal('custom'), customUrl: z.url() }),
]);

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

export const FirstAssistantSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(80),
  personality: z.enum(PERSONALITIES).nullable(),
  // null: chosen from the assistant's id.
  kite: z
    .string()
    .refine((value) => KITES.includes(value), 'Choose a kite')
    .nullable(),
  instructions: z.string().trim().max(20000),
  about: z.string().trim().max(1000),
});
export type FirstAssistant = z.output<typeof FirstAssistantSchema>;

// Writing help for an assistant's instructions (`write`) and its About (`about`).
export const AssistantDraftInputSchema = z.object({
  mode: z.enum(['write', 'about']),
  goal: z.string().trim().min(1).max(20000),
  name: z.string().trim().max(80).optional(),
  personality: z.enum(PERSONALITIES).nullable().optional(),
  answers: z
    .array(z.object({ question: z.string().max(300), answer: z.string().max(2000) }))
    .max(2)
    .optional(),
});
export type AssistantDraftInput = z.output<typeof AssistantDraftInputSchema>;
export type DraftIdea = { label: string; line: string };
export type AssistantDraft = {
  instructions: string;
  ideas: DraftIdea[];
  // `suggested`: the option that the instructions are written with, or -1.
  questions: { question: string; options: DraftIdea[]; suggested: number }[];
  // `fix.label` empty: no fix. `fix.replaces` empty: the line is added.
  tips: { text: string; fix: { label: string; line: string; replaces: string } }[];
  about: string;
};

// The app

export type SpaceView = {
  id: string;
  name: string;
  photo: string | null;
  timeZone: string | null;
  mainAssistantId: string | null;
};
export type AssistantView = {
  id: string;
  spaceId: string;
  name: string;
  personality: Personality | null;
  // The chosen kite, or the one its id gives.
  kite: string;
  about: string;
  isMain: boolean;
};
export type Me = {
  user: {
    id: string;
    name: string;
    email: string;
    role: 'admin' | 'user';
    timeZone: string | null;
    twoFactorEnabled: boolean;
  };
  serverName: string;
  serverTimeZone: string;
  mfaRequired: boolean;
  setupFinished: boolean;
  spaces: SpaceView[];
};

const timeZoneSchema = z.string().refine((value) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}, 'Choose a time zone');

export const ProfileSchema = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(80),
  // null: the server's time zone.
  timeZone: timeZoneSchema.nullable(),
});
export const AboutYouSchema = z.object({ aboutYou: z.string().max(8000) });

// A photo is a small square image, resized in the browser, as a data address.
const PhotoSchema = z
  .string()
  .max(400_000)
  .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, 'Choose a PNG, JPEG or WebP image');

export const NewSpaceSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(60),
  assistantName: z.string().trim().min(1, 'Name the main assistant').max(80),
});
export const SpaceUpdateSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(60),
  photo: PhotoSchema.nullable(),
  timeZone: timeZoneSchema.nullable(),
});

export type Person = {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'user';
  twoFactorEnabled: boolean;
  createdAt: string;
};
export const NewPersonSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(80),
  email: z.email('Enter an email address').max(254),
  password: z.string().min(8, 'Use at least 8 characters').max(128),
});
export const PersonUpdateSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(80),
  email: z.email('Enter an email address').max(254),
});
export const PasswordSchema = z.object({ password: z.string().min(8, 'Use at least 8 characters').max(128) });

export const ServerDetailsSchema = ServerBasicsSchema.extend({ mfaRequired: z.boolean() });
export type ServerDetails = z.output<typeof ServerDetailsSchema>;
