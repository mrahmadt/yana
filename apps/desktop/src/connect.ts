import { addressFromInput, isYanaStatus } from './rules';

// The same shapes as apps/web/src/desktop/bridge.ts, which the connection page uses.
export type ConnectProblem = 'invalid' | 'unreachable' | 'not-yana';
export type ConnectStart = { mode: 'enter' } | { mode: 'unreachable'; server: string };
export type ServerCheck = { ok: true; server: string } | { ok: false; problem: ConnectProblem };

const TIMEOUT_MS = 10_000;

// fetch, or Electron's net.fetch, which uses the system's network settings.
export type Fetcher = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

// Asks the address whether it is a Yana server. Redirects are followed (a proxy sending http to https, for example),
// and the server is where they end.
export async function checkServer(text: string, fetcher: Fetcher): Promise<ServerCheck> {
  const origin = addressFromInput(text);
  if (!origin) return { ok: false, problem: 'invalid' };
  let response: Response;
  try {
    response = await fetcher(`${origin}/api/setup/status`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return { ok: false, problem: 'unreachable' };
  }
  const body: unknown = response.ok ? await response.json().catch(() => null) : null;
  if (!isYanaStatus(body)) return { ok: false, problem: 'not-yana' };
  return { ok: true, server: new URL(response.url || origin).origin };
}
