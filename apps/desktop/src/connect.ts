import { addressFromInput, isYanaStatus, serverOrigin } from './rules';

// The same shapes as apps/web/src/desktop/bridge.ts, which the connection page uses.
export type ConnectProblem = 'invalid' | 'unreachable' | 'not-yana';
export type ConnectStart = { mode: 'enter'; server?: string } | { mode: 'unreachable'; server: string };
export type ServerCheck = { ok: true; server: string } | { ok: false; problem: ConnectProblem };

// Reads an address, following redirects. `url` is where they ended; `body` is null when the answer was not 2xx or not
// JSON. Throws when nothing answered.
export type Fetcher = (url: string) => Promise<{ url: string; body: unknown }>;

// Asks the address whether it is a Yana server. The server is where redirects end (a proxy sending http to https, for
// example).
export async function checkServer(text: string, fetcher: Fetcher): Promise<ServerCheck> {
  const origin = addressFromInput(text);
  if (!origin) return { ok: false, problem: 'invalid' };
  let answer: Awaited<ReturnType<Fetcher>>;
  try {
    answer = await fetcher(`${origin}/api/setup/status`);
  } catch {
    return { ok: false, problem: 'unreachable' };
  }
  const server = serverOrigin(answer.url);
  if (!server || !isYanaStatus(answer.body)) return { ok: false, problem: 'not-yana' };
  return { ok: true, server };
}
