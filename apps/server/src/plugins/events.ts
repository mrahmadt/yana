import { ProtocolError } from '@modelcontextprotocol/client';
import { EVENTS_POLL_METHOD, EventsClientExtension, EventsError } from '@modelcontextprotocol/client/ext/events';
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
  use: (client: Client, definitions: Awaited<ReturnType<typeof definitionsOf>>, deadline: AbortSignal) => Promise<T>,
) {
  const events = new EventsClientExtension();
  const timeout = AbortSignal.timeout(MCP_TIMEOUT_MS);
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
    return await use(client, definitions, deadline);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ReplayUnavailable) throw error;
    if (error instanceof ProtocolError) {
      const refusal = EventsError.fromProtocolError(error);
      if (refusal) throw refusal;
    }
    throw problemOf(timeout.reason ?? error, address, Boolean(access.auth || access.managed));
  } finally {
    deadline.removeEventListener('abort', close);
    await client?.close().catch(() => {});
  }
}
