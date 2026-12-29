import { say } from '@app/text';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db';
import { managedPlugins as table } from '../db/schema';
import type { SecretBox } from '../secret-box';
import { type ManagedService, serving, servingPolicy } from './managed.service';
import { clearKeyPermissions, sameCredentialBinding } from './managed-binding';
import { type Access, connectOver, ServerProblem } from './mcp';

function generation(owner: string, id: string, revision: number, credentialRevision: number) {
  return and(
    eq(table.owner, owner),
    eq(table.userId, owner),
    eq(table.id, id),
    eq(table.revision, revision),
    eq(table.credentialRevision, credentialRevision),
  );
}

export async function saveManagedKey(
  db: Db,
  box: SecretBox,
  owner: string,
  id: string,
  revision: number,
  credentialRevision: number,
  value: string | null,
): Promise<boolean> {
  if (value !== null && !/^[!-~]{1,4096}$/.test(value)) return false;
  return db.transaction(async (tx) => {
    // Activation can clear previousPolicy without changing the installation revision.
    const [row] = await tx
      .select()
      .from(table)
      .where(and(generation(owner, id, revision, credentialRevision), inArray(table.desired, ['running', 'paused'])))
      .for('update');
    if (row?.policy.access !== 'installation') return false;
    const { policy, previousPolicy } = row;
    if (value === null) {
      if (!row.credential && !policy.settings && !previousPolicy?.settings) return false;
    } else if (
      !policy.settings ||
      !policy.headers ||
      (previousPolicy && !sameCredentialBinding(previousPolicy, policy))
    ) {
      return false;
    }
    // A new key may represent a different identity. Preserve blocks and
    // permissions for tools that do not use the key.
    await clearKeyPermissions(tx, id, Object.values((previousPolicy ?? policy).settings ?? {})[0]?.tools ?? []);
    await tx
      .update(table)
      .set({
        credential: value === null ? null : box.seal(value),
        credentialRevision: credentialRevision + 1,
        credentialRejected: false,
      })
      .where(eq(table.id, id));
    return true;
  });
}

const handshake = new Set([
  'server/discover',
  'initialize',
  'notifications/initialized',
  'notifications/cancelled',
  'ping',
]);
const eventsOnly = new Set(['events/list', 'events/poll', 'events/stream']);

// Structured results and elicitation schemas can echo a credential in a property name too.
function hide(value: unknown, key: string): unknown {
  if (typeof value === 'string') return value.replaceAll(key, '[hidden]');
  if (Array.isArray(value)) return value.map((item) => hide(item, key));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [name.replaceAll(key, '[hidden]'), hide(item, key)]),
    );
  return value;
}

export async function installationAccess(options: {
  db: Db;
  box: SecretBox;
  managed: ManagedService;
  owner: string;
  id: string;
  tool?: string;
  expected?: { image: string; credentialRevision?: number };
  authorized: () => Promise<boolean>;
}): Promise<Access | null> {
  const { db, box, managed, owner, id, tool, authorized } = options;
  const row = await managed.get(owner, id);
  if (!row || row.owner !== owner || !(await authorized())) return null;
  const image = serving(row);
  const policy = servingPolicy(row);
  if (!image || policy?.access !== 'installation') return null;
  const binding = Object.values(policy.settings ?? {})[0];
  const needsKey = tool !== undefined && binding?.tools.includes(tool);
  // A choice may have waited for approval while its release or key changed.
  if (
    options.expected &&
    (options.expected.image !== image ||
      options.expected.credentialRevision !== (needsKey ? row.credentialRevision : undefined))
  )
    return null;
  if (needsKey && (!row.credential || row.credentialRejected || binding?.header !== policy.headers?.[0].name))
    return null;
  const { revision, credentialRevision } = row;
  const denied = () => new ServerProblem('unreachable', say('plugins.unreachable', { server: row.plugin }));
  const check = async () => {
    if (!(await authorized())) throw denied();
    const current = await managed.get(owner, id);
    if (
      !current ||
      current.revision !== revision ||
      serving(current) !== image ||
      (needsKey &&
        (current.credentialRevision !== credentialRevision ||
          current.credentialRejected ||
          current.credential !== row.credential))
    )
      throw denied();
  };
  return {
    headers: {},
    managed: async (signal, held, events) => {
      const route = await managed.installationRoute(owner, id);
      if (route.revision !== revision || route.image !== image) throw denied();
      let key: string | undefined;
      let refused = false;
      const request: typeof fetch = async (input, init) => {
        if (refused) throw denied();
        const headers = new Headers(init?.headers);
        if (headers.has('authorization') || (binding && headers.has(binding.header))) throw denied();
        let keyed = false;
        if (init?.method === 'POST' && typeof init.body === 'string') {
          const rpc = JSON.parse(init.body);
          if (rpc?.method === 'tools/call') {
            if (!tool || rpc.params?.name !== tool) throw denied();
            keyed = !!needsKey;
          } else if (
            !handshake.has(rpc?.method) &&
            !(tool === undefined
              ? eventsOnly.has(rpc?.method)
              : rpc?.method === 'resources/read' ||
                (held && rpc?.method === undefined && rpc?.id !== undefined && ('result' in rpc || 'error' in rpc)))
          )
            throw denied();
        } else if ((init?.method !== 'GET' && init?.method !== 'DELETE') || init.body != null) throw denied();
        await check();
        if (keyed && binding && row.credential) {
          key = box.open(row.credential);
          headers.set(binding.header, key);
        }
        const response = await route.request(input, { ...init, headers });
        try {
          await check();
          if (response.status === 401 || response.status === 403) {
            refused = true;
            if (keyed && response.status === 401) {
              await db
                .update(table)
                .set({ credentialRejected: true })
                .where(generation(owner, id, revision, credentialRevision));
              throw new ServerProblem('refused', say('plugins.keyRefused', { server: row.plugin }));
            }
            throw denied();
          }
          if (keyed && !response.ok) throw denied();
          return response;
        } catch (error) {
          await response.body?.cancel().catch(() => {});
          throw error;
        }
      };
      const redact = <T>(value: T): T => (key ? (hide(value, key) as T) : value);
      const client = await connectOver(
        async () => new StreamableHTTPClientTransport(route.endpoint, { fetch: request }),
        {
          signal,
          events,
          held:
            held &&
            (async (params, asking) => {
              await check();
              return held(redact(params), asking);
            }),
        },
      );
      // HTTP headers can arrive long before the last result frame. Check the decoded
      // reply too, and redact using the generation actually sent, even after rotation.
      const result = async <T>(pending: Promise<T>) => {
        try {
          const value = await pending;
          await check();
          return redact(value);
        } catch (error) {
          if (key && !(error instanceof ServerProblem)) throw denied();
          throw error;
        }
      };
      const call = client.callTool.bind(client);
      const read = client.readResource.bind(client);
      client.callTool = (...args) => result(call(...args));
      client.readResource = (...args) => result(read(...args));
      return client;
    },
  };
}
