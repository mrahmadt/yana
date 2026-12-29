import { ProtocolError } from '@modelcontextprotocol/client';
import {
  EVENTS_POLL_METHOD,
  EVENTS_STREAM_METHOD,
  EventsClientExtension,
  EventsError,
} from '@modelcontextprotocol/client/ext/events';
import { z } from 'zod';
import {
  type Access,
  connect,
  INPUT_MAX,
  MCP_TIMEOUT_MS,
  problemOf,
  RESULT_MAX,
  SERVER_TOOLS_MAX,
  toolHash,
} from './mcp';

type Client = Awaited<ReturnType<typeof connect>>;
export type EventSource = { name: string; hash: string; input: Record<string, unknown> };
export const eventHash = (event: { name: string; inputSchema: unknown; payloadSchema: unknown }) =>
  toolHash({ name: event.name, description: 'events/v1', schema: [event.inputSchema, event.payloadSchema] });

const limit = 25;
const pageSchema = z.object({
  cursor: z.string().max(INPUT_MAX).nullish(),
  hasMore: z.boolean().optional(),
  nextPollMs: z.number().nonnegative().optional(),
  truncated: z.boolean().optional(),
  events: z
    .array(
      z.object({
        name: z.string(),
        eventId: z.string().min(1).max(INPUT_MAX),
        timestamp: z.iso.datetime({ offset: true }),
        data: z.record(z.string(), z.unknown()),
      }),
    )
    .max(limit),
});

export class ReplayUnavailable extends Error {}
export type CommitEvents = (page: NonNullable<Awaited<ReturnType<typeof pollEvents>>>) => Promise<boolean>;

// One connection per attempt. Re-open through account lookup and discovery, never
// through the driver's automatic retry with an uncommitted cursor or a new schema.
export function streamEvents(
  address: string,
  access: Access,
  source: EventSource,
  cursor: string | null,
  commit: CommitEvents,
  signal?: AbortSignal,
  allowLoopback = false,
) {
  return withEvents(address, access, signal, allowLoopback, async (client, definitions, deadline, events, active) => {
    const matches = definitions.filter((d) => d.name === source.name);
    const definition = matches[0];
    if (matches.length !== 1 || !definition?.delivery.includes('push') || eventHash(definition) !== source.hash)
      return null;
    if (Buffer.byteLength(JSON.stringify(source.input)) > INPUT_MAX) throw new RangeError('Event arguments too large');
    const transport = client.transport;
    if (!transport) throw new Error('Missing event transport');
    const send = transport.send.bind(transport);
    let started = false;
    let reopening = false;
    transport.send = async (message, options) => {
      if ('method' in message && 'id' in message) {
        if (started || message.method !== EVENTS_STREAM_METHOD) {
          reopening = message.method === EVENTS_STREAM_METHOD;
          void client.close().catch(() => {});
          throw new Error('Event stream must reconnect');
        }
        started = true;
      }
      return send(message, options);
    };
    let gap = false;
    client.onerror = () => void client.close().catch(() => {});
    const sub = await events.subscribe({
      name: source.name,
      arguments: source.input,
      delivery: 'push',
      cursor,
      onGap: () => {
        gap = true;
      },
    });
    try {
      deadline.throwIfAborted();
      const start = sub.cursor;
      if (start === null || start.length > INPUT_MAX || (cursor === null && gap)) throw new ReplayUnavailable();
      if (cursor === null) return start;
      active();
      let saved = cursor;
      // An active frame at the same position does not prove a failing replay
      // recovered. Wait for progress or a healthy end before clearing failures.
      if ((start !== cursor || gap) && !(await commit({ cursor: start, events: [], truncated: gap }))) return saved;
      saved = start;
      const iterator = sub[Symbol.asyncIterator]();
      // Refresh credentials and the approved definition periodically, even on
      // a healthy idle connection. Normal renewal is not a failed check.
      const renewAt = Date.now() + 15 * 60_000;
      let next = iterator.next();
      for (let count = 0; count < 1000; ) {
        // Keep a single outstanding read. Only the consumer cursor is safe on idle.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const idle = new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), 3000);
        });
        const item = await Promise.race([next, idle])
          .catch((error) => {
            if (reopening) return { done: true as const };
            throw error;
          })
          .finally(() => clearTimeout(timer));
        deadline.throwIfAborted();
        if (item?.done) break;
        const at = item ? item.value.cursor : sub.cursor;
        if (at == null || at.length > INPUT_MAX) throw new ReplayUnavailable();
        if (!item && at === saved) {
          if (Date.now() >= renewAt) break;
          continue;
        }
        const page = pageSchema.parse({ events: item ? [item.value] : [], cursor: at });
        if (page.events.some((e) => e.name !== source.name) || Buffer.byteLength(JSON.stringify(page)) > RESULT_MAX)
          throw new RangeError('Invalid event');
        if (!(await commit({ ...page, cursor: at }))) return saved;
        const advanced = at !== saved;
        saved = at;
        if (item) {
          count++;
          if (count === 1000 && saved === start) throw new RangeError('Event cursor did not advance');
          // A peer may give every event except the last in a batch the old
          // cursor. Cutting that batch short on every replay would starve it.
          if ((count >= limit || Date.now() >= renewAt) && advanced) break;
          if (count < 1000) next = iterator.next();
        } else if (Date.now() >= renewAt) break;
      }
      if (saved === cursor && !gap) await commit({ cursor: saved, events: [] });
      return saved;
    } finally {
      await sub.cancel().catch(() => {});
    }
  });
}

// The subscription driver follows hasMore automatically. A scheduled check must commit
// the page before requesting another, including when the server has a large backlog.
export function pollEvents(
  address: string,
  access: Access,
  source: EventSource,
  cursor: string | null,
  signal?: AbortSignal,
  allowLoopback = false,
) {
  return withEvents(address, access, signal, allowLoopback, async (client, definitions, deadline) => {
    const matches = definitions.filter((d) => d.name === source.name);
    const definition = matches[0];
    if (matches.length !== 1 || !definition?.delivery.includes('poll') || eventHash(definition) !== source.hash)
      return null;
    if (Buffer.byteLength(JSON.stringify(source.input)) > INPUT_MAX) throw new RangeError('Event arguments too large');
    const params = { name: source.name, arguments: source.input, cursor, maxEvents: limit };
    const page = await client.request({ method: EVENTS_POLL_METHOD, params }, pageSchema, { signal: deadline });
    deadline.throwIfAborted();
    if (page.cursor == null) throw new ReplayUnavailable();
    // A partial page has no safe checkpoint.
    if (Buffer.byteLength(JSON.stringify(page)) > RESULT_MAX) throw new RangeError('Event page too large');
    if ((page.hasMore || page.events.length) && page.cursor === cursor)
      throw new RangeError('Event cursor did not advance');
    if (page.events.some((e) => e.name !== source.name)) throw new RangeError('Unexpected event type');
    return { ...page, cursor: page.cursor };
  });
}

// Discovery is explicit: pairing and ordinary tool calls never subscribe or list events.
export async function readEvents(address: string, access: Access, signal?: AbortSignal, allowLoopback = false) {
  return withEvents(address, access, signal, allowLoopback, async (_, definitions) => definitions);
}

async function definitionsOf(events: EventsClientExtension) {
  const list = await events.list();
  if (list.events.length > SERVER_TOOLS_MAX) throw new RangeError('Too many event types');
  return list.events.flatMap(({ name, inputSchema, payloadSchema, delivery }) => {
    // Only the SDK subscription driver mirrors arguments to Mcp-Param headers.
    const mirrored = JSON.stringify(inputSchema).includes('"x-mcp-header":');
    const modes = delivery.filter((mode) => (mode === 'poll' && !mirrored) || mode === 'push');
    if (modes.length && JSON.stringify([name, inputSchema, payloadSchema]).length > INPUT_MAX)
      throw new RangeError('Event definition too large');
    return modes.length ? [{ name, inputSchema, payloadSchema, delivery: modes }] : [];
  });
}

async function withEvents<T>(
  address: string,
  access: Access,
  signal: AbortSignal | undefined,
  allowLoopback: boolean,
  use: (
    client: Client,
    definitions: Awaited<ReturnType<typeof definitionsOf>>,
    deadline: AbortSignal,
    events: EventsClientExtension,
    active: () => void,
  ) => Promise<T>,
) {
  const events = new EventsClientExtension();
  signal?.throwIfAborted();
  const controller = new AbortController();
  const timeout = controller.signal;
  const timer = setTimeout(() => controller.abort('timeout'), MCP_TIMEOUT_MS);
  const active = () => clearTimeout(timer);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  deadline.throwIfAborted();
  let client: Client | undefined;
  const close = () => void client?.close().catch(() => {});
  try {
    client = await connect(address, access, allowLoopback, deadline, undefined, events);
    deadline.addEventListener('abort', close, { once: true });
    deadline.throwIfAborted();
    const definitions = client.getProtocolEra() === 'modern' && events.supported ? await definitionsOf(events) : [];
    deadline.throwIfAborted();
    return await use(client, definitions, deadline, events, active);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ReplayUnavailable || error instanceof EventsError) throw error;
    if (error instanceof ProtocolError) {
      const refusal = EventsError.fromProtocolError(error);
      if (refusal) throw refusal;
    }
    throw problemOf(timeout.reason ?? error, address, Boolean(access.auth || access.managed));
  } finally {
    clearTimeout(timer);
    deadline.removeEventListener('abort', close);
    await client?.close().catch(() => {});
  }
}
