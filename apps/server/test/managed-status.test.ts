import { expect, it, vi } from 'vitest';
import type { ManagedService } from '../src/plugins/managed.service';
import { checkManagedStatus } from '../src/plugins/managed-status';
import type { SignedIn } from '../src/plugins/sign-in';

function fixture(padding = '', issuer = 'http://127.0.0.1:8080') {
  const endpoint = new URL('http://127.0.0.1:8080/mcp');
  const values: Record<string, unknown> = {
    'yana://status': { ready: true },
    'yana://account/status': { state: 'disconnected' },
    'yana://services': { supported: [], granted: [] },
    'yana://processing': { pending: 2 },
  };
  const grant = {
    scope: 'yana.status.v1',
    token_type: 'Bearer',
    issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
    access_token: 'monitor',
    expires_in: 120,
  };
  const authorization = async () => ({
    endpoint,
    request: async (url: URL) =>
      Response.json(
        url.pathname === '/token'
          ? grant
          : {
              issuer,
              token_endpoint: `${endpoint.origin}/token`,
              scopes_supported: ['yana.status.v1'],
              grant_types_supported: ['urn:ietf:params:oauth:grant-type:token-exchange'],
            },
      ),
  });
  const request = vi.fn(async (_url: unknown, init: RequestInit) => {
    const { method, id, params } = JSON.parse(String(init.body));
    const result =
      method === 'server/discover'
        ? { supportedVersions: ['2026-07-28'], capabilities: { resources: {} } }
        : method === 'resources/list'
          ? { resources: Object.keys(values).map((uri) => ({ name: uri.slice(7), uri, mimeType: 'application/json' })) }
          : { contents: [{ uri: params.uri, mimeType: 'application/json', text: JSON.stringify(values[params.uri]) }] };
    return Response.json({
      jsonrpc: '2.0',
      id,
      result: {
        ...result,
        resultType: 'complete',
        ttlMs: 0,
        cacheScope: 'private',
        _meta: { padding, 'io.modelcontextprotocol/serverInfo': { name: 'demo', version: '1' } },
      },
    });
  });
  const get = vi.fn(async () => ({ revision: 1, state: 'running' }));
  const managed = { get, authorization, monitoring: async () => ({ endpoint, request }) } as unknown as ManagedService;
  const source = {
    client: { client_id: 'a', client_secret: 'secret' },
    tokens: { access_token: 'account' },
  } as SignedIn;
  const saved = vi.fn(async (): Promise<SignedIn | null> => source);
  return {
    values,
    grant,
    get,
    request,
    saved,
    run: () => checkManagedStatus(managed, 'owner', 'id', async () => source, saved),
  };
}

it('accepts small metadata but rejects an oversized response with the same valid data', async () => {
  expect((await fixture('x').run()).result).toBe('ok');
  expect(await fixture('x'.repeat(65537)).run()).toEqual({ result: 'unavailable' });
});

it('rejects a different issuer, a non-JSON reply and extra resources', async () => {
  const foreign = fixture('', 'https://example.org');
  expect(await foreign.run()).toEqual({ result: 'unavailable' });
  expect(foreign.request).not.toHaveBeenCalled();
  const f = fixture();
  f.request.mockResolvedValueOnce(new Response('private data'));
  expect(await f.run()).toEqual({ result: 'unavailable' });
  f.values['yana://other'] = {};
  expect(await f.run()).toEqual({ result: 'unavailable' });
});

it('uses only a dedicated monitor token and returns a typed snapshot', async () => {
  const f = fixture();
  f.grant.token_type = 'bearer';
  Object.assign(f.grant, { extra: 'ignored' });
  expect(await f.run()).toEqual({
    result: 'ok',
    ready: true,
    state: 'disconnected',
    supported: [],
    granted: [],
    pending: 2,
  });
  for (const [, init] of f.request.mock.calls)
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer monitor');
});

it('discards results when the account disappears or installation changes', async () => {
  const f = fixture();
  f.saved.mockResolvedValueOnce(null);
  expect(await f.run()).toEqual({ result: 'unavailable' });
  expect(f.saved).toHaveBeenCalledOnce();
  f.get
    .mockResolvedValueOnce({ revision: 1, state: 'running' })
    .mockResolvedValueOnce({ revision: 2, state: 'running' });
  expect(await f.run()).toEqual({ result: 'unavailable' });
});

it('never falls back to an account token or accepts a longer lifetime', async () => {
  const f = fixture();
  f.grant.expires_in = 121;
  expect(await f.run()).toEqual({ result: 'unavailable' });
  f.grant.expires_in = 60;
  f.grant.access_token = 'account';
  expect(await f.run()).toEqual({ result: 'unavailable' });
  expect(f.request).not.toHaveBeenCalled();
  const refresh = fixture();
  Object.assign(refresh.grant, { refresh_token: 'forbidden' });
  expect(await refresh.run()).toEqual({ result: 'unavailable' });
  expect(refresh.request).not.toHaveBeenCalled();
});

it('keeps malformed, oversized and unavailable responses out of account state', async () => {
  const f = fixture();
  for (const value of [{ pending: -1 }, { pending: 0, secret: 'hidden' }, { pending: 'x'.repeat(65537) }]) {
    f.values['yana://processing'] = value;
    expect(await f.run()).toEqual({ result: 'unavailable' });
  }
  f.request.mockRejectedValueOnce(new Error('private upstream error'));
  expect(await f.run()).toEqual({ result: 'unavailable' });
});
