import { type Said, saidOf, say } from '@app/text';
import { searchEngine } from './engines';
import { label, SEARCH_TIMEOUT_MS, SearchError, type SearchResult } from './http';
import { type SearchEngineId, type SearchSettings, SearchSettingsSchema } from './settings';

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 20;
const TEST_QUERY = 'Yana assistant';

type Options = { fetch?: typeof fetch; signal?: AbortSignal; limit?: number };

// Runs one engine within the time limit. Every failure becomes a SearchError, except the caller's own abort.
async function tryEngine(
  engine: SearchEngineId,
  settings: SearchSettings,
  query: string,
  options: Options,
): Promise<SearchResult[]> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), SEARCH_TIMEOUT_MS);
  const signal = options.signal === undefined ? timeout.signal : AbortSignal.any([options.signal, timeout.signal]);
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
  try {
    return await searchEngine({ engine, fetch: options.fetch ?? fetch, signal }, settings, query, limit);
  } catch (error) {
    if (options.signal?.aborted) {
      throw options.signal.reason;
    }
    if (error instanceof SearchError) {
      throw error;
    }
    if (timeout.signal.aborted) {
      throw new SearchError(engine, say('search.slow', { engine: label(engine) }));
    }
    // fetch rejects with a TypeError when the name does not resolve or the connection fails.
    throw new SearchError(engine, say('search.unreachable', { engine: label(engine) }));
  } finally {
    clearTimeout(timer);
  }
}

// Asks the main engine, then the backup when the main one fails in any way. An engine that finds nothing has answered.
export async function search(
  settings: SearchSettings,
  query: string,
  options: Options = {},
): Promise<{ engine: SearchEngineId; usedBackup: boolean; results: SearchResult[]; mainError?: string }> {
  try {
    return {
      engine: settings.engine,
      usedBackup: false,
      results: await tryEngine(settings.engine, settings, query, options),
    };
  } catch (mainError) {
    if (!(mainError instanceof SearchError) || settings.backupEngine === null) {
      throw mainError;
    }
    const backup = settings.backupEngine;
    try {
      const results = await tryEngine(backup, settings, query, options);
      return { engine: backup, usedBackup: true, results, mainError: mainError.message };
    } catch (backupError) {
      if (!(backupError instanceof SearchError)) {
        throw backupError;
      }
      throw new SearchError(
        settings.engine,
        say('search.bothFailed', { main: mainError.said, backup: backupError.said }),
      );
    }
  }
}

// One search for a harmless query, for the admin's "Test" button. It checks the settings first.
export async function testSearch(
  settings: SearchSettings,
  options: { fetch?: typeof fetch } = {},
): Promise<
  { ok: true; engine: SearchEngineId; usedBackup: boolean; count: number; mainError?: string } | ({ ok: false } & Said)
> {
  const parsed = SearchSettingsSchema.safeParse(settings);
  if (!parsed.success) {
    return { ok: false, ...saidOf(parsed.error.issues.map((issue) => issue.message).join(' ')) };
  }
  try {
    const found = await search(parsed.data, TEST_QUERY, { fetch: options.fetch, limit: 5 });
    return {
      ok: true,
      engine: found.engine,
      usedBackup: found.usedBackup,
      count: found.results.length,
      ...(found.mainError !== undefined && { mainError: found.mainError }),
    };
  } catch (error) {
    if (error instanceof SearchError) {
      return { ok: false, ...error.said };
    }
    throw error;
  }
}
