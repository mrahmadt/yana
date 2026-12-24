import type { Fetcher } from '../../desktop/src/connect';

const TIMEOUT_MS = 10_000;

export const phoneFetcher: Fetcher = async (url) => {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: stop.signal, credentials: 'omit' });
    const body: unknown = response.ok ? await response.json().catch(() => null) : null;
    return { url: response.url || url, body };
  } finally {
    clearTimeout(timer);
  }
};
