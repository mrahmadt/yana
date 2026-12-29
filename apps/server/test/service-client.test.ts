import { SPEECH_SERVICE } from '@app/contracts';
import { expect, it, vi } from 'vitest';
import type { ManagedService } from '../src/plugins/managed.service';
import { ServiceClient, serviceGrant } from '../src/plugins/service-client';
import type { SignInService } from '../src/plugins/sign-in';

const target = { owner: 'owner', installation: 'plugin', account: 'one' };
const job = {
  id: '1',
  revision: '2',
  service: SPEECH_SERVICE,
  sourceId: 'note',
  conversationId: 'room',
  sentAt: 1,
  durationMs: 3000,
} as const;
function fixture() {
  const endpoint = new URL('http://127.0.0.1:8080/mcp');
  const audio = { type: 'audio', mimeType: 'audio/mp4', data: Buffer.from('0000ftypM4A ').toString('base64') };
  const fields: URLSearchParams[] = [];
  const tokens: string[] = [];
  const tools = ['service_pending', 'service_input', 'service_finish'];
  const request = vi.fn(async (_url: URL, init: RequestInit) => {
    const token = new Headers(init.headers).get('authorization') ?? '';
    tokens.push(token);
    const { id, method, params } = JSON.parse(String(init.body));
    const result =
      method === 'server/discover'
        ? { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } }
        : method === 'tools/list'
          ? {
              tools: (token === 'Bearer pick' ? ['service_choices'] : tools).map((name) => ({
                name,
                inputSchema: { type: 'object' },
              })),
            }
          : params.name === 'service_input'
            ? { content: [audio] }
            : {
                content: [],
                structuredContent:
                  params.name === 'service_choices'
                    ? { items: [{ id: 'room', label: 'Work' }] }
                    : params.name === 'service_pending'
                      ? { jobs: [job], hasMore: false }
                      : { accepted: true },
              };
    return Response.json({
      jsonrpc: '2.0',
      id,
      result: {
        ...result,
        resultType: 'complete',
        ttlMs: 0,
        cacheScope: 'private',
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'demo', version: '1' } },
      },
    });
  });
  const authorization = async () => ({
    endpoint,
    request: async (url: URL, init: RequestInit) => {
      if (url.pathname.endsWith('/oauth-authorization-server'))
        return Response.json({
          issuer: endpoint.origin,
          token_endpoint: `${endpoint.origin}/token`,
          scopes_supported: [SPEECH_SERVICE],
          grant_types_supported: [serviceGrant],
        });
      expect(new Headers(init.headers).get('authorization')).toMatch(/^Basic /);
      const body = init.body as URLSearchParams;
      fields.push(body);
      if (body.get('action') === 'current') return Response.json({ generation: 'lost' });
      return Response.json({
        access_token: body.get('action'),
        token_type: 'Bearer',
        scope: SPEECH_SERVICE,
        generation: 'g',
      });
    },
  });
  const managed = { authorization, monitoring: async () => ({ endpoint, request }) } as unknown as ManagedService;
  const signIns = {
    monitoringCredential: async () => ({
      client: { client_id: 'a', client_secret: 'secret' },
      tokens: { access_token: 'ordinary' },
    }),
  } as unknown as SignInService;
  return { peer: new ServiceClient(managed, signIns), fields, tokens, tools, audio };
}

it('keeps picker and worker requests separate from the account and pins the manual source', async () => {
  const { peer, fields, tokens } = fixture();
  expect(await peer.supports(target, 1)).toBe(true);
  expect(fields).toHaveLength(0);
  expect(await peer.choices(target, 1, { kind: 'rooms' })).toEqual({ items: [{ id: 'room', label: 'Work' }] });
  expect(new Set(tokens)).toEqual(new Set(['Bearer pick']));
  tokens.length = 0;
  const key = await peer.issue(target, 1, {
    selection: { mode: 'manual', sourceId: 'note', revision: '2', durationMs: 3000 },
    since: 1,
  });
  const access = { ...target, revision: 1, key };
  expect(fields[2]?.get('previous')).toBe('lost');
  expect(JSON.parse(fields[2]?.get('policy') ?? '')).toEqual({ mode: 'manual', sourceId: 'note', revision: '2' });
  expect(await peer.pending(access)).toEqual({ jobs: [job], hasMore: false });
  expect((await peer.audio(access, job)).length).toBe(12);
  await peer.finish(access, job, 'completed', 'hello');
  expect(new Set(tokens)).toEqual(new Set(['Bearer activate']));
  await peer.revoke(access);
  expect(fields[3]?.get('token')).toBe('activate');
});
it('rejects a mixed tool set, invalid audio and oversized responses', async () => {
  const { peer, tools, audio } = fixture();
  const key = await peer.issue(target, 1, { selection: { mode: 'all' }, since: 1 });
  const access = { ...target, key, revision: 1 };
  tools.push('send');
  await expect(peer.pending(access)).rejects.toThrow();
  tools.pop();
  audio.data = 'AAAA';
  expect(await peer.audio(access, job)).toBe('invalid');
  audio.data = 'A'.repeat(6 * 1024 * 1024);
  await expect(peer.audio(access, job)).rejects.toThrow();
});
