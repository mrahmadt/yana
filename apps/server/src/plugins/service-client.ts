import { SPEECH_SERVICE, SpeechPageSchema, type SpeechSelection } from '@app/contracts';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ManagedService } from './managed.service';
import { submit } from './managed-revocations';
import { limited } from './managed-status';
import { connectOver } from './mcp';
import { SignInService } from './sign-in';

export const serviceGrant = 'urn:yana:service';
export function supportsSpeech(info: { scopes_supported?: string[]; grant_types_supported?: string[] }) {
  return !!(info.scopes_supported?.includes(SPEECH_SERVICE) && info.grant_types_supported?.includes(serviceGrant));
}
export type Target = { owner: string; installation: string; account: string };
const id = z.string().min(1).max(512);
const issued = z.object({
  access_token: z.string().min(1).max(4096),
  scope: z.literal(SPEECH_SERVICE),
  generation: id,
  token_type: z.literal('Bearer'),
});
export type ServiceKey = z.infer<typeof issued>;
const pending = z.strictObject({
  jobs: z
    .array(
      z.strictObject({
        id,
        revision: id,
        service: z.literal(SPEECH_SERVICE),
        sourceId: id,
        conversationId: id,
        sentAt: z.int().positive(),
        durationMs: z.int().positive().max(3600000),
      }),
    )
    .max(25),
  hasMore: z.boolean(),
});
export type SpeechJob = z.infer<typeof pending>['jobs'][number];
export type ServiceAccess = Target & { revision: number; key: ServiceKey };
const worker = ['service_pending', 'service_input', 'service_finish'];
const invalid = () => new Error('plugins.managedUnavailable');

@Injectable()
export class ServiceClient {
  constructor(
    @Inject(ManagedService) private readonly managed: ManagedService,
    @Inject(SignInService) private readonly signIns: SignInService,
  ) {}
  async supports(t: Target, revision: number) {
    const route = await this.managed.authorization(t.owner, t.installation, revision);
    const r = await limited(route.request)(new URL('/.well-known/oauth-authorization-server', route.endpoint));
    const info = z
      .object({
        issuer: z.literal(route.endpoint.origin),
        token_endpoint: z.literal(new URL('/token', route.endpoint).href),
        scopes_supported: z.array(id),
        grant_types_supported: z.array(id),
      })
      .parse(await r.json());
    return supportsSpeech(info);
  }
  private async exchange(t: Target, revision: number, action: string) {
    const saved = await this.signIns.monitoringCredential(t.owner, t.installation, t.account);
    if (!saved) throw invalid();
    const route = await this.managed.authorization(t.owner, t.installation, revision);
    const body = new URLSearchParams({
      grant_type: serviceGrant,
      scope: SPEECH_SERVICE,
      resource: route.endpoint.href,
      account_token: saved.tokens.access_token,
      action,
    });
    return {
      body,
      send: (form: URLSearchParams) =>
        submit({ ...route, request: limited(route.request) }, '/token', saved.client, form),
    };
  }
  async cancel(t: Target, revision: number) {
    const { body, send } = await this.exchange(t, revision, 'cancel');
    z.strictObject({ cancelled: z.literal(true) }).parse(await (await send(body)).json());
  }
  async issue(t: Target, revision: number, policy?: { selection: SpeechSelection; since: number }) {
    const { body, send } = await this.exchange(t, revision, policy ? 'activate' : 'pick');
    if (policy) {
      const s = policy.selection;
      // A previous activation may have committed before its response was lost.
      const query = new URLSearchParams(body);
      query.set('action', 'current');
      const current = await send(query);
      body.set('previous', z.strictObject({ generation: id }).parse(await current.json()).generation);
      body.set(
        'policy',
        JSON.stringify(
          s.mode === 'manual'
            ? { mode: s.mode, sourceId: s.sourceId, revision: s.revision }
            : { ...s, since: policy.since },
        ),
      );
    }
    const response = await send(body);
    return issued.parse(await response.json());
  }
  async revoke(t: ServiceAccess) {
    const saved = await this.signIns.monitoringCredential(t.owner, t.installation, t.account);
    if (!saved) throw invalid();
    const route = await this.managed.authorization(t.owner, t.installation, t.revision);
    const result = await submit(route, '/revoke', saved.client, new URLSearchParams({ token: t.key.access_token }));
    await result.body?.cancel();
  }
  private async call(t: ServiceAccess, name: string, args: Record<string, unknown>) {
    const route = await this.managed.monitoring(t.owner, t.installation, t.revision);
    const signal = AbortSignal.timeout(20000);
    const request = limited(route.request, name === 'service_input' ? 6 * 1024 * 1024 : 131072);
    const client = await connectOver(
      async () =>
        new StreamableHTTPClientTransport(route.endpoint, {
          requestInit: { headers: { authorization: `Bearer ${t.key.access_token}` } },
          fetch: (url, init) =>
            request(url, { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal }),
        }),
      { signal },
    );
    try {
      const list = await client.listTools();
      const allowed = name === 'service_choices' ? [name] : worker;
      if (
        list.nextCursor ||
        list.tools.length !== allowed.length ||
        !allowed.every((n) => list.tools.some((tool) => tool.name === n))
      )
        throw invalid();
      const result = await client.callTool({ name, arguments: args });
      if (result.isError) throw invalid();
      return result;
    } finally {
      await client.close();
    }
  }
  async choices(t: Target, revision: number, input: { kind: 'rooms' | 'notes'; cursor?: string }) {
    const key = await this.issue(t, revision);
    const result = SpeechPageSchema.parse(
      (await this.call({ ...t, revision, key }, 'service_choices', input)).structuredContent,
    );
    if (input.kind === 'notes' && result.items.some((n) => !n.sentAt || !n.durationMs || !n.revision)) throw invalid();
    return result;
  }
  async pending(t: ServiceAccess, cursor?: string) {
    return pending.parse((await this.call(t, 'service_pending', cursor ? { cursor } : {})).structuredContent);
  }
  async audio(t: ServiceAccess, { id, revision }: SpeechJob) {
    const { content, structuredContent } = await this.call(t, 'service_input', { id, revision });
    if (structuredContent)
      return z.strictObject({ status: z.enum(['invalid', 'unavailable']) }).parse(structuredContent).status;
    const part = content[0];
    if (content.length !== 1 || part?.type !== 'audio' || part.mimeType !== 'audio/mp4') return 'invalid' as const;
    const bytes = Buffer.from(part.data, 'base64');
    if (
      bytes.length > 4 * 1024 * 1024 ||
      bytes.length < 12 ||
      bytes.toString('ascii', 4, 8) !== 'ftyp' ||
      bytes.toString('base64') !== part.data
    )
      return 'invalid' as const;
    return bytes;
  }
  async finish(
    t: ServiceAccess,
    { id, revision }: SpeechJob,
    status: 'completed' | 'invalid' | 'uncertain' | 'cancelled' | 'unavailable',
    text?: string,
  ) {
    const result = await this.call(t, 'service_finish', { id, revision, status, ...(text && { text }) });
    return z.strictObject({ accepted: z.boolean() }).parse(result.structuredContent).accepted;
  }
}
