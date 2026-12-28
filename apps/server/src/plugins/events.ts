import { EventsClientExtension } from '@modelcontextprotocol/client/ext/events';
import { type Access, connect, INPUT_MAX, MCP_TIMEOUT_MS, problemOf, SERVER_TOOLS_MAX } from './mcp';

// Discovery is explicit: pairing and ordinary tool calls never subscribe or list events.
export async function readEvents(address: string, access: Access, signal?: AbortSignal, allowLoopback = false) {
  const events = new EventsClientExtension();
  const timeout = AbortSignal.timeout(MCP_TIMEOUT_MS);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  deadline.throwIfAborted();
  let client: Awaited<ReturnType<typeof connect>> | undefined;
  const close = () => void client?.close().catch(() => {});
  try {
    client = await connect(address, access, allowLoopback, deadline, undefined, events);
    deadline.addEventListener('abort', close, { once: true });
    deadline.throwIfAborted();
    if (client.getProtocolEra() !== 'modern' || !events.supported) return [];
    const list = await events.list();
    deadline.throwIfAborted();
    if (list.events.length > SERVER_TOOLS_MAX) throw new RangeError('Too many event types');
    return list.events.flatMap(({ name, inputSchema, payloadSchema, delivery }) => {
      const modes = delivery.filter((mode) => mode === 'poll' || mode === 'push');
      if (modes.length && JSON.stringify([name, inputSchema, payloadSchema]).length > INPUT_MAX)
        throw new RangeError('Event definition too large');
      return modes.length ? [{ name, inputSchema, payloadSchema, delivery: modes }] : [];
    });
  } catch (error) {
    signal?.throwIfAborted();
    throw problemOf(timeout.reason ?? error, address, Boolean(access.auth || access.managed));
  } finally {
    deadline.removeEventListener('abort', close);
    await client?.close().catch(() => {});
  }
}
