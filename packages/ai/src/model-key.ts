// Dates at the end of an id: 20250929, or 2024-08-06.
const TRAILING_DATE = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/;
// A version written with a dash: the -4-5 of claude-sonnet-4-5, but not the -3-70b of llama-3-70b.
const DASHED_VERSION = /-(\d+)-(\d)(?=-|$)/g;
// Keys that the rules give two spellings of one model. OpenAI's chat-latest is a model of its own.
const ALIASES: Readonly<Record<string, string>> = { chat: 'chat-latest' };

// The key that names a model across providers: anthropic/claude-sonnet-4.5 and claude-sonnet-4-5-20250929 both become
// claude-sonnet-4.5. A trailing -latest goes; a `:suffix` stays, as the variant that it names is another offer.
export function modelKey(id: string): string {
  const lower = id.toLowerCase();
  const name = lower.slice(lower.lastIndexOf('/') + 1);
  const colon = name.indexOf(':');
  const base = colon === -1 ? name : name.slice(0, colon);
  const suffix = colon === -1 ? '' : name.slice(colon);
  const key =
    base
      .replace(TRAILING_DATE, '')
      .replace(/-latest$/, '')
      .replace(DASHED_VERSION, '-$1.$2') + suffix;
  return Object.hasOwn(ALIASES, key) ? (ALIASES[key] ?? key) : key;
}

// The models that Yana trusts to judge for a person, by model key, strong, fast and cheap first.
export const TRUSTED_JUDGE_MODELS: readonly string[] = [
  'claude-haiku-5.5',
  'gpt-6.1-terra',
  'gemini-3.8-flash',
  'gpt-5-mini',
  'claude-haiku-4.5',
  'claude-sonnet-5.5',
  'gemini-4-argon',
  'gpt-5',
];

// The image models that Automatic takes first, by model key: good and not the dearest. With none of them, the first
// of the connection's list.
export const PICTURE_MODELS: readonly string[] = [
  'gpt-image-2.6-flare',
  'gemini-nano-banana-3',
  'gpt-image-2.5-flare',
  'gpt-image-2',
  'gemini-3.1-flash-image',
];

// The only video models that Automatic takes, by model key, cheap ones first: prices differ by more than ten times.
export const VIDEO_MODELS: readonly string[] = [
  'grok-imagine-video-1.5-lite',
  'gemini-omni-1.2-flash',
  'veo-3.1-lite',
  'gemini-omni-1.1-flash',
];
