import { z } from 'zod';

export const SEARCH_ENGINE_IDS = [
  'keenable',
  'parallel',
  'brave',
  'exa',
  'tavily',
  'perplexity',
  'firecrawl',
  'serper',
  'searxng',
  'duckduckgo',
] as const;
export type SearchEngineId = (typeof SEARCH_ENGINE_IDS)[number];

export type SearchEngineInfo = {
  id: SearchEngineId;
  label: string;
  needsKey: boolean;
  needsUrl: boolean;
  keyUrl?: string;
};

// Keenable and Parallel work without a key (at lower free limits) and take one when it is given.
export const SEARCH_ENGINES: readonly SearchEngineInfo[] = [
  { id: 'keenable', label: 'Keenable', needsKey: false, needsUrl: false, keyUrl: 'https://keenable.ai' },
  { id: 'parallel', label: 'Parallel', needsKey: false, needsUrl: false, keyUrl: 'https://platform.parallel.ai' },
  {
    id: 'brave',
    label: 'Brave Search',
    needsKey: true,
    needsUrl: false,
    keyUrl: 'https://api-dashboard.search.brave.com',
  },
  { id: 'exa', label: 'Exa', needsKey: true, needsUrl: false, keyUrl: 'https://dashboard.exa.ai/api-keys' },
  { id: 'tavily', label: 'Tavily', needsKey: true, needsUrl: false, keyUrl: 'https://app.tavily.com' },
  {
    id: 'perplexity',
    label: 'Perplexity',
    needsKey: true,
    needsUrl: false,
    keyUrl: 'https://www.perplexity.ai/account/api/keys',
  },
  {
    id: 'firecrawl',
    label: 'Firecrawl',
    needsKey: true,
    needsUrl: false,
    keyUrl: 'https://www.firecrawl.dev/app/api-keys',
  },
  { id: 'serper', label: 'Serper', needsKey: true, needsUrl: false, keyUrl: 'https://serper.dev/api-keys' },
  { id: 'searxng', label: 'SearXNG', needsKey: false, needsUrl: true },
  { id: 'duckduckgo', label: 'DuckDuckGo', needsKey: false, needsUrl: false },
];

export function engineInfo(id: SearchEngineId): SearchEngineInfo {
  const info = SEARCH_ENGINES.find((engine) => engine.id === id);
  if (info === undefined) {
    throw new Error(`Unknown search engine: ${id}`);
  }
  return info;
}

export type SearchSettings = {
  engine: SearchEngineId;
  backupEngine: SearchEngineId | null;
  searxngUrl: string | null;
  keys: Partial<Record<SearchEngineId, string>>;
  useModelSearch: boolean;
};

// What a new server starts with: engines that work without a key. The admin changes them in Settings.
export const DEFAULT_SEARCH: Omit<SearchSettings, 'keys'> = {
  engine: 'keenable',
  backupEngine: 'parallel',
  searxngUrl: null,
  useModelSearch: false,
};

export function isHttpUrl(text: string): boolean {
  const url = URL.parse(text);
  return url !== null && (url.protocol === 'http:' || url.protocol === 'https:');
}

const engineSchema = z.enum(SEARCH_ENGINE_IDS);

export const SearchSettingsSchema: z.ZodType<SearchSettings> = z
  .strictObject({
    engine: engineSchema,
    backupEngine: engineSchema.nullable(),
    searxngUrl: z.string().trim().max(2048).nullable(),
    // A key goes in a header, so it holds no spaces or line breaks.
    keys: z.partialRecord(
      engineSchema,
      z
        .string()
        .trim()
        .max(500)
        .regex(/^[\x21-\x7E]*$/, 'An API key must not contain spaces or special characters.'),
    ),
    useModelSearch: z.boolean(),
  })
  .superRefine((settings, ctx) => {
    if (settings.backupEngine === settings.engine) {
      ctx.addIssue({
        code: 'custom',
        path: ['backupEngine'],
        message: 'The backup engine must be different from the main engine.',
      });
    }
    const used = settings.backupEngine === null ? [settings.engine] : [settings.engine, settings.backupEngine];
    for (const id of used) {
      const info = engineInfo(id);
      if (info.needsKey && !settings.keys[id]) {
        ctx.addIssue({ code: 'custom', path: ['keys', id], message: `${info.label} needs an API key.` });
      }
    }
    const url = settings.searxngUrl;
    if (used.includes('searxng') ? url === null || !isHttpUrl(url) : url !== null && url !== '' && !isHttpUrl(url)) {
      ctx.addIssue({ code: 'custom', path: ['searxngUrl'], message: 'SearXNG needs an http or https URL.' });
    }
  });
