import { randomUUID } from 'node:crypto';
import { type ManagedHandoff, type ManagedPair, PLUGINS_MAX } from '@app/contracts';
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  registerClient,
  startAuthorization,
} from '@modelcontextprotocol/client';
import { HttpException, Inject, Injectable } from '@nestjs/common';
import { ConflictException, NotFoundException } from '../errors';
import { PluginCatalogService } from './catalog';
import { ManagedService } from './managed.service';
import { ManagedRevocations, submit } from './managed-revocations';
import { statusExchange, supportsStatus } from './managed-status';
import { readManagedTools } from './mcp';
import { PluginsService } from './plugins.service';
import { serviceGrant, supportsSpeech } from './service-client';
import type { SignedIn } from './sign-in';

// The redirect is inspected inside the tunnel. Neither the browser nor the server visits it.
const callback = 'http://127.0.0.1/callback';
const ended = () => new NotFoundException('plugins.signInEnded');
const changed = () => new ConflictException('plugins.managedChanged');
type Route = Awaited<ReturnType<ManagedService['authorization']>>;

async function begin(route: Route, previous: SignedIn | null) {
  const { endpoint: resource, request: fetchFn } = route;
  const origin = resource.origin;
  const discovery = await discoverOAuthServerInfo(resource, { fetchFn });
  const metadata = discovery.authorizationServerMetadata;
  if (
    discovery.resourceMetadata?.resource !== resource.href ||
    discovery.authorizationServerUrl !== origin ||
    metadata?.issuer !== origin ||
    metadata.authorization_endpoint !== `${origin}/authorize` ||
    metadata.registration_endpoint !== `${origin}/register` ||
    metadata.token_endpoint !== `${origin}/token`
  )
    throw ended();
  const client =
    previous?.client ??
    (await registerClient(origin, {
      metadata,
      fetchFn,
      clientMetadata: {
        redirect_uris: [callback],
        client_name: 'Yana',
        token_endpoint_auth_method: 'client_secret_basic',
        grant_types: [
          'authorization_code',
          'refresh_token',
          ...(supportsStatus(metadata) ? [statusExchange] : []),
          ...(supportsSpeech(metadata) ? [serviceGrant] : []),
        ],
        response_types: ['code'],
      },
    }));
  const state = randomUUID();
  const { authorizationUrl, codeVerifier } = await startAuthorization(origin, {
    metadata,
    clientInformation: client,
    redirectUrl: callback,
    state,
    resource,
  });
  const pushed = await submit(route, '/par', client, authorizationUrl.searchParams);
  const { request_uri, expires_in } = (await pushed.json()) as Record<string, unknown>;
  if (
    typeof request_uri !== 'string' ||
    !request_uri ||
    typeof expires_in !== 'number' ||
    !Number.isSafeInteger(expires_in) ||
    expires_in <= 0
  )
    throw ended();
  const url = new URL(metadata.authorization_endpoint);
  url.search = new URLSearchParams({ request_uri, client_id: client.client_id }).toString();
  const first = await fetchFn(url);
  const next = URL.parse(first.headers.get('location') ?? '', url.href);
  if (first.status !== 303 || next?.origin !== origin || next.pathname !== '/continue') throw ended();
  // The pushed request has been consumed. The connector can end its session sooner.
  return { client, state, codeVerifier, discovery, next, expiresAt: Date.now() + 10 * 60_000 };
}

type Flow = Awaited<ReturnType<typeof begin>> & {
  owner: string;
  installation: string;
  input: ManagedPair;
  warningAcceptance?: { version: number; at: number };
  name: string;
  open: boolean;
  busy: boolean;
  completing?: boolean;
};

// A restart invalidates outstanding handoffs. Exchanged grants are tracked until adopted or revoked.
@Injectable()
export class ManagedPairing {
  private readonly pending = new Map<string, Flow>();
  constructor(
    @Inject(ManagedService) private readonly managed: ManagedService,
    @Inject(PluginsService) private readonly plugins: PluginsService,
    @Inject(PluginCatalogService) private readonly catalog: PluginCatalogService,
    @Inject(ManagedRevocations) private readonly revocations: ManagedRevocations,
  ) {}

  private find(owner: string, id: string) {
    const flow = this.pending.get(id);
    if (!flow || flow.owner !== owner || (!flow.completing && Date.now() >= flow.expiresAt)) throw ended();
    return flow;
  }
  cancel(owner: string, id: string) {
    this.find(owner, id);
    this.pending.delete(id);
  }
  cancelAccount(installation: string, accountId: string) {
    for (const [id, p] of this.pending)
      if (p.installation === installation && 'accountId' in p.input && p.input.accountId === accountId) {
        if (p.completing) throw changed();
        this.pending.delete(id);
      }
  }
  async start(owner: string, installation: string, input: ManagedPair): Promise<ManagedHandoff> {
    const row = await this.managed.get(owner, installation);
    if (!row) throw new NotFoundException('plugins.gone');
    const warning = row.policy.pairingWarning;
    if (row.revision !== input.revision || warning?.version !== input.acceptedWarning) throw changed();
    const warningAcceptance = warning && { version: warning.version, at: Date.now() };
    const route = await this.managed.authorization(owner, installation, input.revision).catch(() => {
      throw changed();
    });
    const listing = this.catalog.managedPackage(route.plugin, route.image);
    const owned = await this.plugins.list(owner);
    const existing = owned.find((plugin) => plugin.id === installation);
    if (!existing && owned.length >= PLUGINS_MAX) throw new ConflictException('plugins.full', { count: PLUGINS_MAX });
    const name = listing?.name ?? existing?.name;
    if (!name) throw changed();
    const previous =
      'accountId' in input ? await this.plugins.managedCredential(owner, installation, input.accountId) : null;
    if ('accountId' in input && !previous) throw new NotFoundException('plugins.accountGone');
    if ('label' in input) {
      const accounts = existing?.server?.accounts ?? [];
      if (accounts.some((a) => a.label.toLowerCase() === input.label.toLowerCase()))
        throw new ConflictException('plugins.labelTaken');
      if (accounts.length >= 20) throw new ConflictException('plugins.accountsFull');
    }
    const started = await begin(route, previous).catch(() => {
      throw ended();
    });
    await this.managed.recordSupport(
      owner,
      installation,
      input.revision,
      !!supportsStatus(started.discovery.authorizationServerMetadata ?? {}),
    );
    for (const [key, p] of this.pending) if (p.installation === installation) this.pending.delete(key);
    const id = randomUUID();
    this.pending.set(id, { ...started, owner, installation, name, input, warningAcceptance, open: false, busy: false });
    setTimeout(
      () => {
        if (!this.pending.get(id)?.completing) this.pending.delete(id);
      },
      Math.max(0, started.expiresAt - Date.now()),
    ).unref();
    return { id, expiresAt: started.expiresAt };
  }

  private async route(p: Flow) {
    return this.managed.authorization(p.owner, p.installation, p.input.revision).catch(() => {
      throw changed();
    });
  }
  async page(owner: string, id: string) {
    const p = this.find(owner, id);
    if (p.open || p.busy) throw ended();
    p.busy = true;
    try {
      const route = await this.route(p);
      const response = await route.request(p.next);
      if (
        response.status !== 200 ||
        response.headers.get('content-type')?.split(';')[0] !== 'text/html' ||
        !response.body
      )
        throw ended();
      const reader = response.body.getReader();
      const parts: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 1_000_000) {
          await reader.cancel();
          throw ended();
        }
        parts.push(value);
      }
      if (!size) throw ended();
      this.find(owner, id);
      p.open = true;
      return Buffer.concat(parts).toString('utf8');
    } catch {
      this.pending.delete(id);
      throw ended();
    } finally {
      p.busy = false;
    }
  }

  async poll(owner: string, id: string) {
    const p = this.find(owner, id);
    if (!p.open || p.busy) return { state: 'waiting' };
    p.busy = true;
    try {
      const route = await this.route(p);
      const response = await route.request(p.next);
      await response.body?.cancel();
      if (response.status === 200) return { state: 'waiting' };
      const back = URL.parse(response.headers.get('location') ?? '');
      const code = back?.searchParams.get('code');
      if (
        response.status !== 303 ||
        !back ||
        back.origin + back.pathname !== callback ||
        back.searchParams.get('state') !== p.state ||
        !code ||
        back.searchParams.has('error')
      )
        throw ended();
      this.find(owner, id);
      p.completing = true;
      const { cleanup, signIn } = await this.revocations.track(
        p.installation,
        'accountId' in p.input ? p.input.accountId : null,
        route,
        async (tx) => {
          this.find(owner, id);
          const exchangeRoute = await this.managed
            .authorization(owner, p.installation, p.input.revision, tx)
            .catch(() => {
              throw changed();
            });
          const tokens = await exchangeAuthorization(route.endpoint.origin, {
            metadata: p.discovery.authorizationServerMetadata,
            clientInformation: p.client,
            authorizationCode: code,
            codeVerifier: p.codeVerifier,
            redirectUri: callback,
            resource: route.endpoint,
            fetchFn: exchangeRoute.request,
          });
          return {
            managed: { owner, id: p.installation },
            warningAcceptance: p.warningAcceptance,
            client: p.client,
            tokens,
            discovery: p.discovery,
            redirectUrl: callback,
            expiresAt: tokens.expires_in === undefined ? null : Date.now() + tokens.expires_in * 1000,
          };
        },
      );
      try {
        const { tokens } = signIn;
        if (tokens.token_type.toLowerCase() !== 'bearer') throw ended();
        this.find(owner, id);
        const client = await this.managed.connect(owner, p.installation, {
          authorization: `Bearer ${tokens.access_token}`,
        });
        const tools = await readManagedTools(client, p.name).finally(() => client.close());
        const saved = await this.plugins.pairAccount(
          owner,
          p.installation,
          p.input,
          signIn,
          p.name,
          tools,
          cleanup,
          () => this.pending.get(id) === p,
        );
        if ('error' in saved) throw changed();
      } finally {
        await this.revocations.attempt(cleanup);
      }
      this.pending.delete(id);
      return { state: 'connected' };
    } catch (error) {
      this.pending.delete(id);
      throw error instanceof HttpException ? error : ended();
    } finally {
      p.busy = false;
    }
  }
}
