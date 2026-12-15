import { describe, expect, it } from 'vitest';
import { type SearchSettings, SearchSettingsSchema } from './index';

const base: SearchSettings = {
  engine: 'duckduckgo',
  backupEngine: null,
  searxngUrl: null,
  keys: {},
  useModelSearch: false,
};

const messages = (settings: unknown) => {
  const parsed = SearchSettingsSchema.safeParse(settings);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
};

describe('SearchSettingsSchema', () => {
  it('accepts engines that need no key', () => {
    expect(messages(base)).toEqual([]);
    expect(messages({ ...base, engine: 'keenable', backupEngine: 'parallel' })).toEqual([]);
  });

  it('requires a key for a key engine, as main or backup', () => {
    expect(messages({ ...base, engine: 'brave' })).toEqual(['Brave Search needs an API key.']);
    expect(messages({ ...base, backupEngine: 'tavily', keys: { tavily: '  ' } })).toEqual(['Tavily needs an API key.']);
    expect(messages({ ...base, engine: 'brave', keys: { brave: 'abc123' } })).toEqual([]);
  });

  it('refuses a key with spaces', () => {
    expect(messages({ ...base, engine: 'exa', keys: { exa: 'abc def' } })).toHaveLength(1);
  });

  it('requires an http(s) URL for SearXNG', () => {
    const issue = 'SearXNG needs an http or https URL.';
    expect(messages({ ...base, engine: 'searxng' })).toEqual([issue]);
    expect(messages({ ...base, backupEngine: 'searxng', searxngUrl: 'ftp://search.lan' })).toEqual([issue]);
    expect(messages({ ...base, backupEngine: 'searxng', searxngUrl: 'not a url' })).toEqual([issue]);
    expect(messages({ ...base, engine: 'searxng', searxngUrl: 'http://search.lan:8080' })).toEqual([]);
  });

  it('requires the backup to differ from the main engine', () => {
    expect(messages({ ...base, backupEngine: 'duckduckgo' })).toEqual([
      'The backup engine must be different from the main engine.',
    ]);
  });

  it('refuses unknown engines and fields', () => {
    expect(messages({ ...base, engine: 'google' })).toHaveLength(1);
    expect(messages({ ...base, extra: true })).toHaveLength(1);
  });
});
