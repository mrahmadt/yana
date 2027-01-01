import { z } from 'zod';

// AI use for the Usage pages of the server and of a space, from the recorded model calls.

export const USAGE_PERIODS = ['today', '30d', 'all'] as const;
export type UsagePeriod = (typeof USAGE_PERIODS)[number];
export const UsagePeriodSchema = z.enum(USAGE_PERIODS).default('30d');

// The kinds of model call that Yana records.
export const USAGE_KINDS = [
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
  'ideas',
] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

// The connections whose price is the value of what a plan already covers, not a charge.
export const PLAN_PROVIDERS: readonly string[] = ['chatgpt', 'github-copilot'];

// Totals of some calls. A count is null when no call reported it, never zero for unknown. `usd` is a decimal number as
// text, null when no call has a price; `unpriced` is how many calls have none, so a total with both is partial.
export type UsageTotals = {
  calls: number;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  usd: string | null;
  unpriced: number;
};

// `provider` is null for a call whose connection was deleted before Yana kept it.
export type UsageModelRow = UsageTotals & {
  provider: string | null;
  providerLabel: string | null;
  model: string;
  name: string;
};
export type UsageKindRow = UsageTotals & { kind: UsageKind };
// `userId` null: a person who was deleted, or a call made for nobody.
export type UsagePersonRow = UsageTotals & { userId: string | null; name: string | null; photo: string | null };
// `assistantId` null: assistants deleted from the space, or with `ideas`, the ideas of the space, which no assistant makes.
export type UsageAssistantRow = UsageTotals & {
  assistantId: string | null;
  ideas: boolean;
  name: string | null;
  kite: string | null;
  photo: string | null;
};

// Use over time: a bar for each day, or for each month when all time is longer than two months; `date` is the local day,
// or the first of the month. Days without calls are there too. Today has no bars.
export type UsageBar = { date: string; usd: string | null; tokens: number };
export type UsageSeries = { step: 'day' | 'month'; bars: UsageBar[] };

type UsageReport = {
  period: UsagePeriod;
  timeZone: string;
  // The start of the period, or of the first call for all time (null when there is none), and the end.
  from: string | null;
  to: string;
  total: UsageTotals;
  api: UsageTotals;
  plans: UsageTotals;
  models: UsageModelRow[];
  series: UsageSeries;
  // Some prices were set after the call, with the prices of the time Yana first could.
  earlierEstimates: boolean;
};

// Voice notes that plugins had turned into text, in the period and in this month, with the month's limit in minutes
// (null: off).
export type UsageSpeech = { ms: number; monthMs: number; minutes: number | null };
// Voice through the AI providers in the period; the price is not known. `plugins` is null when they never used it and it
// is off.
export type UsageVoice = { dictationMs: number; readAloudCharacters: number; plugins: UsageSpeech | null };
export type ServerUsage = UsageReport & {
  activity: UsageKindRow[];
  people: UsagePersonRow[];
  voice: UsageVoice | null;
};
export type SpaceUsage = UsageReport & { assistants: UsageAssistantRow[] };

// Input plus output: what a total of tokens means on the Usage pages (cache and reasoning are inside them).
export const usageTokens = (totals: Pick<UsageTotals, 'input' | 'output'>) =>
  (totals.input ?? 0) + (totals.output ?? 0);
