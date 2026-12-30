import { createHash } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { isIP } from 'node:net';
import { PLUGIN_NAME_MAX } from '@app/contracts';
import { isPublicAddress } from '@app/search';
import { type Said, say } from '@app/text';
import {
  Client,
  discoverOAuthServerInfo,
  type ElicitResult,
  type OAuthClientProvider,
  SdkError,
  SdkErrorCode,
  StreamableHTTPClientTransport,
  type Transport,
  UnauthorizedError,
} from '@modelcontextprotocol/client';
import type { EventsClientExtension } from '@modelcontextprotocol/client/ext/events';
import { Agent, buildConnector, fetch as undiciFetch } from 'undici';
import { z } from 'zod';
import { VIEWS_SHOWN, viewOfTool } from './views';

// Remote MCP servers, through the official SDK. Every request the SDK makes (and each step of a redirect it follows
// itself) goes through `guardedFetch`, which reaches public addresses only.

// Each request to a server, at most; a tool's call as well.
export const MCP_TIMEOUT_MS = 60_000;
// How long a server that holds its call open waits for the person's answer, and such a call at most.
export const HELD_QUESTION_MS = 10 * 60_000;
export const HELD_CALL_MS = 2 * HELD_QUESTION_MS + MCP_TIMEOUT_MS;
// A tool's input as the model reads it, at most, in characters.
export const INPUT_MAX = 40_000;
// The tools read from one server, at most: far more than servers have, against one that never ends its list.
export const SERVER_TOOLS_MAX = 1_000;
// What a call's text may hold before the step saves it.
export const RESULT_MAX = 200_000;
// A tool's description, at most, as the model reads it.
export const DESCRIPTION_MAX = 1_024;

// A server's words on one line, without control characters, cut to `max`.
export const plain = (text: string, max: number) => {
  const flat = text
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

export class ServerProblem extends Error {
  readonly said: Said;
  constructor(
    readonly kind: 'address' | 'unreachable' | 'refused' | 'timeout' | 'server' | 'signIn',
    // With its key, for a common failure.
    said: Said | string,
    // The server does not accept the key (401). A 403 can be about the one action.
    readonly badKey = false,
  ) {
    super(typeof said === 'string' ? said : said.message);
    this.said = typeof said === 'string' ? { message: said } : said;
  }
}

const blocked = () => Object.assign(new Error('blocked address'), { code: 'EBLOCKED' });

// A fetch that connects only to public addresses: the lookup keeps public ones, and every connection to an address
// written as numbers (which skips the lookup), redirects too, is checked. `allowLoopback`: the tests' servers on this
// machine. `timeoutMs`: a whole request ends after it.
export function guardedFetch(allowLoopback = false, timeoutMs?: number, silenceMs?: number): typeof fetch {
  const allowed = (address: string) => isPublicAddress(address) || (allowLoopback && /^(127\.|::1$)/.test(address));
  const connector = buildConnector({
    lookup: (hostname, options, callback) =>
      dnsLookup(hostname, { ...options, all: true }, (error, found) => {
        if (error) return callback(error, '', 4);
        const kept = (found as LookupAddress[]).filter((entry) => allowed(entry.address));
        if (kept.length === 0) return callback(blocked(), '', 4);
        if (options.all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, kept);
        callback(null, kept[0]?.address ?? '', kept[0]?.family ?? 4);
      }),
  });
  const numbersOk = (hostname: string) => {
    const host = hostname.replace(/^\[|\]$/g, '');
    return !isIP(host) || allowed(host);
  };
  const agent = new Agent({
    // A held call is silent while the person answers: longer than the five minutes that undici allows.
    ...(silenceMs && { bodyTimeout: silenceMs, headersTimeout: silenceMs }),
    connect: (options, callback) => {
      if (!numbersOk(options.hostname)) return callback(blocked(), null);
      connector(options, callback);
    },
  });
  return ((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (!numbersOk(url.hostname)) return Promise.reject(blocked());
    const signal = timeoutMs
      ? init?.signal
        ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs)
      : init?.signal;
    return undiciFetch(
      input as never,
      { ...(init as object), ...(signal && { signal }), dispatcher: agent } as never,
    ).then(
      // As the platform's own Response: the SDK reads OAuth errors only from one that is `instanceof Response`.
      (response) => {
        const own = new Response(response.body as ConstructorParameters<typeof Response>[0], {
          status: response.status,
          statusText: response.statusText,
          headers: [...response.headers],
        });
        Object.defineProperty(own, 'url', { value: response.url });
        return own;
      },
    );
  }) as typeof fetch;
}

// The address of a server, as it may be added: https, or http on this machine for the tests.
export function serverAddress(text: string, allowLoopback = false): URL | null {
  const url = URL.parse(text.trim());
  if (!url || url.username || url.password) return null;
  if (url.protocol === 'https:') return url;
  if (allowLoopback && url.protocol === 'http:' && url.hostname === '127.0.0.1') return url;
  return null;
}

export type Headers = Record<string, string>;
// How a connection proves who it is: a key header, or a sign-in (the SDK sends its token and refreshes it).
export type Access = {
  headers: Headers;
  auth?: OAuthClientProvider;
  managed?: (signal?: AbortSignal, held?: Held, events?: EventsClientExtension) => Promise<Client>;
};

// Answers a question of a server that holds its call open.
export type Held = (params: unknown, signal: AbortSignal) => Promise<ElicitResult>;

// A client over the transport that `transport` makes, new for each try. With `held`, the server is told that Yana takes
// questions.
export async function connectOver(
  transport: () => Promise<Transport>,
  {
    signal,
    held,
    events,
    timeout = MCP_TIMEOUT_MS,
  }: { signal?: AbortSignal; held?: Held; events?: EventsClientExtension; timeout?: number },
): Promise<Client> {
  const open = async (mode: 'auto' | 'legacy') => {
    const client = new Client(
      { name: 'Yana', version: '1' },
      {
        versionNegotiation: { mode },
        // One extension instance belongs to one client. A legacy retry cannot offer Events.
        ...(events && mode === 'auto' && { extensions: [events] }),
        capabilities: { extensions: VIEWS_SHOWN, ...(held && { elicitation: { form: {}, url: {} } }) },
        ...(held && { inputRequired: { autoFulfill: false } }),
      },
    );
    if (held)
      client.setRequestHandler('elicitation/create', (request, { mcpReq }) => held(request.params, mcpReq.signal));
    try {
      await client.connect(await transport(), { timeout, ...(signal && { signal }) });
      return client;
    } catch (error) {
      await client.close().catch(() => {});
      throw error;
    }
  };
  // The newest protocol the server speaks, else the one with sessions. An older server may fail on the question
  // which it speaks (as with HTTP 500): asked again as one.
  return open('auto').catch((error) => {
    if (!signal?.aborted && error instanceof SdkError && error.code === SdkErrorCode.EraNegotiationFailed)
      return open('legacy');
    throw error;
  });
}

// A connection to a server by its address.
export async function connect(
  address: string,
  access: Access,
  allowLoopback = false,
  signal?: AbortSignal,
  held?: Held,
  events?: EventsClientExtension,
): Promise<Client> {
  try {
    if (access.managed) return await access.managed(signal, held, events);
    if (address.startsWith('managed:')) throw new SignInNeeded();
    return await connectOver(
      async () =>
        new StreamableHTTPClientTransport(new URL(address), {
          fetch: guardedFetch(allowLoopback, undefined, held && HELD_CALL_MS),
          requestInit: { headers: access.headers },
          ...(access.auth && { authProvider: access.auth }),
        }),
      { signal, held, events },
    );
  } catch (error) {
    throw problemOf(error, address, Boolean(access.auth || access.managed));
  }
}

// A signed-in account whose sign-in can no longer be refreshed: the person must sign in again.
export class SignInNeeded extends Error {
  constructor() {
    super('The sign-in has expired');
  }
}

// A signed-in account whose token the server refused before it was due, now refreshed: the call may be tried again.
export class SignInRenewed extends Error {
  constructor() {
    super('The sign-in was renewed');
  }
}

// Why a request to a server failed, in words for the person and the model. `signedIn`: the account signed in rather
// than giving a key.
export function problemOf(error: unknown, address: string, signedIn = false): ServerProblem {
  if (error instanceof ServerProblem) return error;
  const host = URL.parse(address)?.host || address;
  const cause = (error as { cause?: unknown })?.cause;
  if (error instanceof SignInNeeded || cause instanceof SignInNeeded)
    return new ServerProblem('signIn', say('plugins.needsSignIn', { server: host }));
  if (error instanceof SignInRenewed || cause instanceof SignInRenewed)
    return new ServerProblem('server', `${host} refused the sign-in, so Yana renewed it. Try again.`);
  const text =
    error instanceof Error
      ? `${error.message} ${String((error as { cause?: { code?: string } }).cause?.code ?? '')}`
      : String(error);
  const status = (error as { status?: unknown }).status;
  if (error instanceof UnauthorizedError || status === 401 || status === 403)
    return signedIn
      ? new ServerProblem('signIn', say('plugins.needsSignIn', { server: host }))
      : new ServerProblem('refused', say('plugins.keyRefused', { server: host }), status !== 403);
  if (/timed? ?out|timeout/i.test(text)) return new ServerProblem('timeout', say('plugins.slow', { server: host }));
  if (/EBLOCKED|blocked address/.test(text))
    return new ServerProblem('address', `${host} is not a public address, so Yana does not connect to it.`);
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|socket|network/i.test(text))
    return new ServerProblem('unreachable', say('plugins.unreachable', { server: host }));
  if (typeof status === 'number')
    return new ServerProblem('server', `${host} answered with an error (HTTP ${status}).`);
  return new ServerProblem('server', `${host} answered with an error: ${text.trim().slice(0, 300)}`);
}

export type ServerTool = {
  name: string;
  description: string;
  schema: Record<string, unknown>;
  readOnly: boolean;
  hash: string;
  // The address of its view, or null.
  view: string | null;
  // Who may call it: an assistant, the server's views, or both.
  callers: 'both' | 'assistant' | 'views';
};

// JSON with its keys in order, for a hash that does not depend on how a server orders them.
export const canonical = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(',')}]`
    : value && typeof value === 'object'
      ? `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
          .join(',')}}`
      : JSON.stringify(value ?? null);

export const toolHash = (tool: { name: string; description: string; schema: unknown }) =>
  createHash('sha256')
    .update(canonical([tool.name, tool.description, tool.schema]))
    .digest('hex');

// What a reference of a schema points to in that schema (`#/$defs/File`).
const pointed = (schema: unknown, ref: string) =>
  ref
    .split('/')
    .slice(1)
    .reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], schema);

// How long a schema gets once each reference is replaced by what it points to; Infinity when one holds itself.
function writtenOut(schema: unknown): number {
  const known = new Map<string, number>();
  const lengthOf = (node: unknown): number => {
    if (!node || typeof node !== 'object') return JSON.stringify(node)?.length ?? 0;
    let length = 2;
    for (const [key, value] of Object.entries(node))
      if (key !== '$defs' && key !== 'definitions') length += key.length + 4 + lengthOf(value);
    const { $ref } = node as { $ref?: unknown };
    if (typeof $ref !== 'string') return length;
    if (!known.has($ref)) {
      known.set($ref, Number.POSITIVE_INFINITY);
      known.set($ref, lengthOf(pointed(schema, $ref)));
    }
    return length + (known.get($ref) ?? 0);
  };
  return lengthOf(schema);
}

// Whether a schema names an argument in characters that a provider refuses.
const oddArgument = (node: unknown): boolean =>
  Boolean(node && typeof node === 'object') &&
  Object.entries(node as object).some(
    ([key, value]) =>
      (key === 'properties' &&
        value &&
        typeof value === 'object' &&
        Object.keys(value).some((name) => !/^[\w.-]{1,64}$/.test(name))) ||
      oddArgument(value),
  );

// A tool's input for the model. Every tool is offered: one input that a provider refuses would fail the whole request,
// so references are written out, and what still does not fit becomes an open object with the server's own description
// of it as text. `fixed`: the arguments that Yana adds, kept in the open object.
export function toolInput(schema: Record<string, unknown>, fixed: z.ZodRawShape = {}): z.ZodType {
  try {
    if (writtenOut(schema) <= INPUT_MAX) {
      const input = z.fromJSONSchema({ type: 'object', ...schema } as never);
      const sent = z.toJSONSchema(input, { io: 'input' });
      if (sent.type === 'object' && !JSON.stringify(sent).includes('"$ref"') && !oddArgument(sent)) return input;
    }
  } catch {}
  const text = JSON.stringify(schema);
  return z
    .looseObject(fixed)
    .describe(
      `The arguments, as the server describes them in JSON Schema: ${text.length > INPUT_MAX ? `${text.slice(0, INPUT_MAX)}…` : text}`,
    );
}

// A server's name and tools, read once.
export async function readServer(
  address: string,
  access: Access,
  allowLoopback = false,
): Promise<{ name: string; tools: ServerTool[]; more: boolean }> {
  const client = await connect(address, access, allowLoopback);
  try {
    const name = URL.parse(address)?.host ?? address;
    return await (access.managed ? readManagedTools(client, name) : readTools(client, name));
  } catch (error) {
    throw problemOf(error, address, Boolean(access.auth || access.managed));
  } finally {
    await client.close().catch(() => {});
  }
}

// Managed plugins may advertise only events. Ordinary remote servers keep
// their existing compatibility path even when they omit capabilities.
export async function readManagedTools(client: Client, named: string) {
  if (client.getServerCapabilities()?.tools) return readTools(client, named);
  return { name: serverName(client, named), tools: [], more: false };
}

function serverName(client: Client, named: string) {
  const info = client.getServerVersion();
  return plain(info?.title ?? info?.name ?? '', PLUGIN_NAME_MAX) || named;
}

// The name and tools of the server that a client speaks to. `named`: its name when it gives none.
export async function readTools(client: Client, named: string) {
  const tools: ServerTool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: MCP_TIMEOUT_MS });
    for (const tool of page.tools) {
      if (tools.length >= SERVER_TOOLS_MAX) break;
      const description = plain(tool.description ?? tool.title ?? '', DESCRIPTION_MAX);
      const schema = (tool.inputSchema ?? {}) as Record<string, unknown>;
      const { name } = tool;
      const { view, callers } = viewOfTool(tool._meta);
      tools.push({
        name,
        description,
        schema,
        readOnly: tool.annotations?.readOnlyHint === true,
        hash: toolHash({ name, description, schema }),
        view,
        callers,
      });
    }
    cursor = tools.length < SERVER_TOOLS_MAX ? page.nextCursor : undefined;
  } while (cursor);
  return {
    name: serverName(client, named),
    tools: tools.sort((a, b) => a.name.localeCompare(b.name)),
    more: tools.length >= SERVER_TOOLS_MAX,
  };
}

// What a call gave: its text for the model (other parts named), and whether the server said it failed.
export function resultOf(result: { content?: unknown; isError?: unknown; structuredContent?: unknown }): {
  text: string;
  failed: boolean;
} {
  const parts = Array.isArray(result.content) ? (result.content as { type?: string; text?: unknown }[]) : [];
  const texts = parts.map((part) =>
    part.type === 'text' && typeof part.text === 'string'
      ? part.text
      : `[${part.type === 'image' ? 'a picture' : part.type === 'audio' ? 'a sound' : 'an attachment'}, not shown]`,
  );
  if (texts.length === 0 && result.structuredContent !== undefined)
    texts.push(JSON.stringify(result.structuredContent));
  const text = texts.join('\n\n');
  return {
    text: text.length > RESULT_MAX ? `${text.slice(0, RESULT_MAX)}\n[cut: the answer was longer]` : text,
    failed: result.isError === true,
  };
}

// The name a reply offers for a server's tool: `<slug>__<tool>`, in the characters every provider takes, at most 64.
export const offeredName = (slug: string, tool: string) =>
  `${slug}__${tool.replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(0, 64);

// A short name for a server, from its name: lowercase letters and digits, at most 20, not one of `taken`.
export function slugFor(name: string, taken: string[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 16) || 'server';
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) if (!taken.includes(`${base}${n}`)) return `${base}${n}`;
}

// What reading a server again found against its saved tools (by name): new ones, changed ones (another definition)
// and gone ones; and `seen`, which names exactly what was read, so that Accept saves what the person saw.
// A tool that stops (or starts) saying it only reads counts as changed: that decides whether it asks again. So does one
// with another view or other callers.
export function toolChanges(
  saved: {
    name: string;
    description: string;
    hash: string;
    readOnly?: boolean;
    view?: string | null;
    callers?: string;
  }[],
  read: ServerTool[],
) {
  const changes: { name: string; change: 'new' | 'changed' | 'gone'; description: string }[] = [];
  for (const tool of read) {
    const before = saved.find((each) => each.name === tool.name);
    if (
      !before ||
      before.hash !== tool.hash ||
      (before.readOnly ?? tool.readOnly) !== tool.readOnly ||
      (before.view ?? null) !== tool.view ||
      (before.callers ?? 'both') !== tool.callers
    )
      changes.push({
        name: tool.name,
        change: before ? 'changed' : 'new',
        description: tool.description,
      });
  }
  for (const tool of saved)
    if (!read.some((each) => each.name === tool.name))
      changes.push({ name: tool.name, change: 'gone', description: tool.description });
  changes.sort((a, b) => a.name.localeCompare(b.name));
  const seen = createHash('sha256')
    .update(
      read
        .map((tool) => `${tool.name}\n${tool.hash}\n${tool.readOnly}\n${tool.view}\n${tool.callers}`)
        .sort()
        .join('\n'),
    )
    .digest('hex');
  return { changes, seen };
}

// Whether a server that refused Yana takes a sign-in: where its authorization server says so. `selfRegister`: Yana
// can register itself there; otherwise the person brings their own app's client ID. Null: no sign-in found.
export async function signInOf(address: string, allowLoopback = false): Promise<{ selfRegister: boolean } | null> {
  try {
    const info = await discoverOAuthServerInfo(address, { fetchFn: guardedFetch(allowLoopback) });
    const metadata = info.authorizationServerMetadata;
    if (!metadata?.authorization_endpoint) return null;
    return { selfRegister: Boolean(metadata.registration_endpoint) };
  } catch {
    return null;
  }
}
