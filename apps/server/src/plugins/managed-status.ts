import type { ManagedAccountStatus } from '@app/contracts';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { noteError } from '../quiet-errors';
import type { ManagedService } from './managed.service';
import { connectOver } from './mcp';
import type { SignedIn } from './sign-in';

const scope = 'yana.status.v1';
export const statusExchange = 'urn:ietf:params:oauth:grant-type:token-exchange';
export function supportsStatus(info: { scopes_supported?: string[]; grant_types_supported?: string[] }) {
  return info.scopes_supported?.includes(scope) && info.grant_types_supported?.includes(statusExchange);
}
const access = 'urn:ietf:params:oauth:token-type:access_token';
const metadata = z.object({
  issuer: z.string(),
  token_endpoint: z.string(),
  scopes_supported: z.array(z.string()).optional(),
  grant_types_supported: z.array(z.string()).optional(),
});
const credential = z.object({
  token_type: z.string().regex(/^bearer$/i),
  refresh_token: z.never().optional(),
  issued_token_type: z.literal(access),
  scope: z.literal(scope),
  expires_in: z.int().min(1).max(120),
  access_token: z.string().min(1).max(4096),
});
const services = z
  .array(z.string().regex(/^[a-z0-9._-]{1,64}$/))
  .max(16)
  .refine((ids) => new Set(ids).size === ids.length);
const resources = {
  'yana://status': z.strictObject({ ready: z.boolean() }),
  'yana://account/status': z.strictObject({ state: z.enum(['connected', 'disconnected', 'reconnect', 'unknown']) }),
  'yana://services': z
    .strictObject({ supported: services, granted: services })
    .refine((s) => s.granted.every((id) => s.supported.includes(id))),
  'yana://processing': z.strictObject({ pending: z.int().nonnegative() }),
};
const unavailable = { result: 'unavailable' } as const;

// Only small, complete JSON replies are used for monitoring. Bound the body before SDK parsing.
export function limited(request: typeof fetch, limit = 65536): typeof fetch {
  return async (url, init) => {
    const response = await request(url, init);
    if (
      !response.ok ||
      !response.body ||
      response.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json'
    ) {
      await response.body?.cancel();
      throw new Error('status');
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > limit) throw new Error('status');
        chunks.push(part.value);
      }
      return new Response(Buffer.concat(chunks), { headers: { 'content-type': 'application/json' } });
    } finally {
      await reader.cancel();
    }
  };
}

export async function discoverStatus(endpoint: URL, request: typeof fetch) {
  const response = await limited(request)(new URL('/.well-known/oauth-authorization-server', endpoint), {
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('status');
  const info = metadata.parse(await response.json());
  if (info.issuer !== endpoint.origin || info.token_endpoint !== new URL('/token', endpoint).href)
    throw new Error('status');
  return !!supportsStatus(info);
}

export async function checkManagedStatus(
  managed: ManagedService,
  owner: string,
  id: string,
  current: () => Promise<SignedIn | null>,
  saved: () => Promise<SignedIn | null>,
): Promise<ManagedAccountStatus> {
  try {
    const install = await managed.get(owner, id);
    if (install?.state !== 'running') return unavailable;
    const auth = await managed.authorization(owner, id, install.revision);
    const request = limited(auth.request);
    const tokenUrl = new URL('/token', auth.endpoint);
    if (!(await discoverStatus(auth.endpoint, auth.request))) return { result: 'unsupported' };
    const source = await current();
    if (!source?.client.client_secret) return unavailable;
    const basic = Buffer.from(
      `${encodeURIComponent(source.client.client_id)}:${encodeURIComponent(source.client.client_secret)}`,
    ).toString('base64');
    const response = await request(tokenUrl, {
      method: 'POST',
      headers: { authorization: `Basic ${basic}` },
      body: new URLSearchParams({
        grant_type: statusExchange,
        scope,
        resource: auth.endpoint.href,
        subject_token_type: access,
        subject_token: source.tokens.access_token,
      }),
    });
    const token = credential.parse(await response.json());
    if (token.access_token === source.tokens.access_token) return unavailable;
    const route = await managed.monitoring(owner, id, install.revision);
    if (route.endpoint.href !== auth.endpoint.href) return unavailable;
    const signal = AbortSignal.timeout(15000);
    const client = await connectOver(
      async () =>
        new StreamableHTTPClientTransport(route.endpoint, {
          fetch: limited(route.request),
          requestInit: { headers: { authorization: `Bearer ${token.access_token}` } },
        }),
      { signal },
    );
    try {
      const list = await client.listResources({}, { signal });
      const names = Object.keys(resources);
      if (
        list.nextCursor !== undefined ||
        list.resources.length !== names.length ||
        !names.every((uri) => list.resources.some((r) => r.uri === uri))
      )
        return unavailable;
      const read = async <K extends keyof typeof resources>(uri: K): Promise<z.output<(typeof resources)[K]>> => {
        const { contents } = await client.readResource({ uri }, { signal });
        const item = contents[0];
        if (contents.length !== 1 || item?.uri !== uri || item.mimeType !== 'application/json' || !('text' in item))
          throw new Error('status');
        return resources[uri].parse(JSON.parse(item.text)) as z.output<(typeof resources)[K]>;
      };
      const result = {
        result: 'ok' as const,
        ...(await read('yana://status')),
        ...(await read('yana://account/status')),
        ...(await read('yana://services')),
        ...(await read('yana://processing')),
      };
      const after = await managed.get(owner, id);
      if (
        after?.revision !== install.revision ||
        after.state !== 'running' ||
        (await saved())?.tokens.access_token !== source.tokens.access_token
      )
        return unavailable;
      return result;
    } finally {
      await client.close();
    }
  } catch {
    // Only the ordinary refresh path can mark sign-in required. Never log the peer response.
    noteError('plugins', new Error('Managed account status check failed'));
    return unavailable;
  }
}
