import { randomUUID } from 'node:crypto';
import type { SavedApp } from '@app/contracts';
import {
  auth,
  discoverOAuthServerInfo,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  OAuthError,
  RegistrationRejectedError,
  refreshAuthorization,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
} from '@modelcontextprotocol/client';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, isNull, lt, sql } from 'drizzle-orm';
import type { Config } from '../config';
import type { Db } from '../db';
import { pluginAccounts, pluginServers, pluginSignIns, plugins } from '../db/schema';
import { RemoteAccessService } from '../remote/remote.service';
import type { SecretBox } from '../secret-box';
import { CONFIG, DB, SECRET_BOX } from '../tokens';
import { PluginCatalogService } from './catalog';
import { ManagedService } from './managed.service';
import { type Access, guardedFetch, ServerProblem, SignInNeeded, SignInRenewed } from './mcp';

// Where a service sends the person back after they signed in.
export const SIGN_IN_RETURN = '/api/plugins/oauth/callback';
// How long a sign-in waits for the person.
const SIGN_IN_MS = 10 * 60_000;
// A token refreshed at most this long before it expires.
const REFRESH_EARLY_MS = 60_000;
// How long a request to a sign-in service may take.
const TOKEN_MS = 15_000;
// How long a service's sign-in page may take to say that it refuses Yana.
const PAGE_MS = 5_000;

// What a sign-in on its way keeps: the client (registered, or the person's own app), the PKCE verifier and the
// discovery of the start, which the return is checked against.
// `own`: the client is the person's own app.
type Flow = {
  client?: StoredOAuthClientInformation;
  own?: true;
  verifier?: string;
  discovery?: OAuthDiscoveryState;
};

// An account the person signed in to: the client, its tokens and when the access token expires (ms), and the return
// address it was registered with. `own`: the client is the person's own app, which they may use again.
export type SignedIn = {
  warningAcceptance?: { version: number; at: number };
  managed?: { owner: string; id: string };
  client: StoredOAuthClientInformation;
  own?: true;
  tokens: StoredOAuthTokens;
  expiresAt: number | null;
  redirectUrl: string;
  discovery?: OAuthDiscoveryState;
};

const expiry = (tokens: StoredOAuthTokens) =>
  typeof tokens.expires_in === 'number' ? Date.now() + tokens.expires_in * 1000 : null;

// The SDK's view of a sign-in: what it asks for and where it saves. `kept` receives the link and the tokens.
function provider(
  redirectUrl: string,
  flow: Flow,
  kept: { link?: string; tokens?: StoredOAuthTokens },
  state?: string,
): OAuthClientProvider {
  return {
    get redirectUrl() {
      return redirectUrl;
    },
    get clientMetadata() {
      return {
        client_name: 'Yana',
        redirect_uris: [redirectUrl],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      };
    },
    ...(state && { state: () => state }),
    clientInformation: () => flow.client,
    saveClientInformation: (client) => {
      flow.client = client;
    },
    tokens: () => kept.tokens,
    saveTokens: (tokens) => {
      kept.tokens = tokens;
    },
    redirectToAuthorization: (url) => {
      kept.link = url.href;
    },
    saveCodeVerifier: (verifier) => {
      flow.verifier = verifier;
    },
    codeVerifier: () => {
      if (!flow.verifier) throw new Error('This sign-in has no verifier');
      return flow.verifier;
    },
    discoveryState: () => flow.discovery,
    saveDiscoveryState: (discovery) => {
      flow.discovery = discovery;
    },
  };
}

// Whether two sign-in services are the same one: a client secret goes only to the service it was saved for.
const sameService = (saved: string | URL | undefined, now: string | URL | null) =>
  Boolean(saved && now && URL.parse(String(saved))?.href === URL.parse(String(now))?.href);

const hostOf = (address: string) => URL.parse(address)?.host ?? address;

// Sign-ins to remote servers (OAuth with PKCE): started by the person, finished when the service sends them back (or
// they paste the address it ended on), then taken by a new server or account. Tokens are sealed, and refreshed under
// a lock per account, since a refresh token may be used once.
@Injectable()
export class SignInService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(RemoteAccessService) private readonly remote: RemoteAccessService,
    @Inject(PluginCatalogService) private readonly catalog: PluginCatalogService,
    @Inject(ManagedService) private readonly managed: ManagedService,
  ) {}

  private get loopback() {
    return this.config.WEB_ALLOW_LOOPBACK === true;
  }

  // Where the service sends the person back: this server's public address when it has one over https; otherwise this
  // computer, where the person pastes the address the browser ended on (`paste`) unless they use Yana there.
  async returnAddress(): Promise<{ url: string; paste: boolean }> {
    const { url, reach } = await this.remote.publicAddress();
    const base = URL.parse(url);
    if (base && (reach !== 'local' || base.protocol === 'https:'))
      return { url: `${base.origin}${SIGN_IN_RETURN}`, paste: false };
    return this.thisComputer();
  }

  private thisComputer() {
    return { url: `http://127.0.0.1:${this.config.PORT}${SIGN_IN_RETURN}`, paste: true };
  }

  // The person's accounts that were signed in with an own app, the newest first; `first` before them, then those of the
  // same address. Any server can name a service as its own and would get the token, so an app is used again only for
  // the same address or for a server of the catalog.
  private async ownApps(userId: string, address: string, first?: string) {
    const rows = await this.db
      .select({
        id: pluginAccounts.id,
        label: pluginAccounts.label,
        signIn: pluginAccounts.signIn,
        plugin: plugins.name,
        address: pluginServers.address,
      })
      .from(pluginAccounts)
      .innerJoin(plugins, eq(plugins.id, pluginAccounts.pluginId))
      .innerJoin(pluginServers, eq(pluginServers.pluginId, plugins.id))
      .where(and(eq(plugins.userId, userId), sql`${pluginAccounts.signIn} is not null`))
      .orderBy(desc(pluginAccounts.createdAt), pluginAccounts.id);
    const rank = (row: (typeof rows)[number]) => (row.id === first ? 0 : row.address === address ? 1 : 2);
    const listed = this.catalog.signIn(address) !== undefined;
    return rows
      .filter((row) => listed || row.address === address)
      .flatMap((row) => {
        const signedIn = row.signIn ? this.box.openJson<SignedIn>(row.signIn) : null;
        return signedIn?.own ? [{ ...row, signedIn }] : [];
      })
      .sort((a, b) => rank(a) - rank(b));
  }

  // The apps of the person's own that can sign in to a server: those saved for the sign-in service it names, each once.
  async savedApps(userId: string, address: string, first?: string): Promise<SavedApp[]> {
    const rows = await this.ownApps(userId, address, first);
    if (rows.length === 0) return [];
    const service = await discoverOAuthServerInfo(address, { fetchFn: guardedFetch(this.loopback, TOKEN_MS) }).then(
      (info) => info.authorizationServerUrl,
      () => null,
    );
    const { url } = await this.returnAddress();
    const fits = rows.filter(({ signedIn }) => sameService(signedIn.discovery?.authorizationServerUrl, service));
    return fits
      .filter(
        (row, n) => fits.findIndex((each) => each.signedIn.client.client_id === row.signedIn.client.client_id) === n,
      )
      .map(({ id, label, plugin, signedIn }) => ({
        accountId: id,
        plugin,
        label,
        clientId: signedIn.client.client_id,
        returnKnown: signedIn.redirectUrl === url,
      }));
  }

  // Starts a sign-in: registers Yana with the service unless the person brings their own app, and gives the link to
  // open. Some services send people back only to addresses they know or to this computer: where one refuses this
  // server's public address, the sign-in comes back to this computer, and the person pastes the address. `appOf`: with
  // the app of that account, only at the sign-in service it was saved for. Throws a ServerProblem in plain words.
  async start(
    userId: string,
    address: string,
    client?: { id: string; secret?: string },
    appOf?: string,
  ): Promise<{ id: string; link: string; paste: boolean }> {
    const id = randomUUID();
    const saved = appOf
      ? (await this.ownApps(userId, address)).find((account) => account.id === appOf)?.signedIn
      : undefined;
    if (appOf && !saved) throw new ServerProblem('signIn', 'This app is no longer saved. Give its client ID.');
    const own = saved
      ? { id: saved.client.client_id, ...(saved.client.client_secret && { secret: saved.client.client_secret }) }
      : client;
    let back = await this.returnAddress();
    let begun: { flow: Flow; page: URL };
    try {
      const first = this.begin(id, address, back.url, own);
      if (own || back.paste) begun = await first;
      else {
        const refused = await first.then(
          ({ page }) => this.pageRefuses(page),
          (error) => error instanceof RegistrationRejectedError,
        );
        const local = this.thisComputer();
        const second = refused ? await this.begin(id, address, local.url).catch(() => null) : null;
        if (second && !(await this.pageRefuses(second.page))) {
          back = local;
          begun = second;
        } else begun = await first;
      }
      if (
        saved &&
        !sameService(saved.discovery?.authorizationServerUrl, begun.flow.discovery?.authorizationServerUrl ?? null)
      )
        throw new ServerProblem('signIn', `This app was not made for the sign-in of ${hostOf(address)}.`);
    } catch (error) {
      if (error instanceof ServerProblem) throw error;
      if (error instanceof RegistrationRejectedError || /regist/i.test(String((error as Error)?.message)))
        throw new ServerProblem(
          'signIn',
          `${hostOf(address)} does not let Yana register itself. Use your own app's client ID.`,
        );
      throw new ServerProblem(
        'signIn',
        `${hostOf(address)} could not start the sign-in: ${String((error as Error)?.message ?? error).slice(0, 300)}`,
      );
    }
    await this.db.delete(pluginSignIns).where(lt(pluginSignIns.expiresAt, new Date()));
    await this.db.insert(pluginSignIns).values({
      id,
      userId,
      address,
      redirectUrl: back.url,
      flow: this.box.sealJson(begun.flow),
      expiresAt: new Date(Date.now() + SIGN_IN_MS),
    });
    return { id, link: begun.page.href, paste: back.paste };
  }

  // A sign-in that comes back to `redirectUrl`: the client it uses, and the service's page to open.
  private async begin(
    id: string,
    address: string,
    redirectUrl: string,
    own?: { id: string; secret?: string },
  ): Promise<{ flow: Flow; page: URL }> {
    const flow: Flow = own
      ? { client: { client_id: own.id, ...(own.secret && { client_secret: own.secret }) }, own: true }
      : {};
    const kept: { link?: string } = {};
    await auth(provider(redirectUrl, flow, kept, id), {
      serverUrl: address,
      fetchFn: guardedFetch(this.loopback, TOKEN_MS),
    });
    const page = kept.link ? URL.parse(kept.link) : null;
    const known = this.catalog.signIn(address);
    if (page && known && 'link' in known)
      for (const [name, value] of Object.entries(known.link ?? {}))
        if (!page.searchParams.has(name)) page.searchParams.set(name, value);
    if (!page || !(page.protocol === 'https:' || (this.loopback && page.protocol === 'http:')))
      throw new ServerProblem('signIn', `${hostOf(address)} did not give a sign-in page.`);
    return { flow, page };
  }

  // Whether a sign-in page answers at once that the request is wrong (400), as services do that let Yana register but
  // do not know its return address. Any other answer, or none, is left for the person's browser.
  private async pageRefuses(page: URL): Promise<boolean> {
    try {
      const answer = await guardedFetch(this.loopback, PAGE_MS)(page, {
        redirect: 'manual',
        headers: { accept: 'text/html' },
      });
      await answer.body?.cancel();
      return answer.status === 400;
    } catch {
      return false;
    }
  }

  // The service sent the person back to `back` (or they pasted it): exchanges the code once. `userId`: only that
  // person's sign-in (a paste, or a return in a browser signed in to Yana). Returns why it failed, or null, and the
  // service's host.
  async finish(back: URL, userId: string | null): Promise<{ error: string | null; host: string | null }> {
    const row = await this.pending(back, userId);
    if (typeof row === 'string') return { error: row, host: null };
    return { error: await this.exchange(back, row), host: hostOf(row.address) };
  }

  private async pending(back: URL, userId: string | null) {
    const id = back.searchParams.get('state') ?? '';
    if (!/^[0-9a-f-]{36}$/.test(id)) return 'This is not the address of a sign-in.';
    const [row] = await this.db
      .select()
      .from(pluginSignIns)
      .where(
        and(
          eq(pluginSignIns.id, id),
          sql`${pluginSignIns.expiresAt} > now()`,
          isNull(pluginSignIns.tokens),
          isNull(pluginSignIns.error),
          userId ? eq(pluginSignIns.userId, userId) : undefined,
        ),
      );
    return row ?? 'This sign-in has ended. Start it again.';
  }

  private async exchange(back: URL, row: typeof pluginSignIns.$inferSelect): Promise<string | null> {
    const id = row.id;
    const fail = async (error: string) => {
      await this.db
        .update(pluginSignIns)
        .set({ error })
        .where(and(eq(pluginSignIns.id, id), isNull(pluginSignIns.tokens)));
      return error;
    };
    const refused = back.searchParams.get('error');
    if (refused)
      return fail(
        `${hostOf(row.address)} did not sign you in: ${(back.searchParams.get('error_description') ?? refused).slice(0, 300)}`,
      );
    const code = back.searchParams.get('code');
    if (!code) return fail('The address has no sign-in code.');
    const flow = this.box.openJson<Flow>(row.flow);
    const kept: { tokens?: StoredOAuthTokens } = {};
    const iss = back.searchParams.get('iss');
    try {
      await auth(provider(row.redirectUrl, flow, kept), {
        serverUrl: row.address,
        authorizationCode: code,
        ...(iss && { iss }),
        fetchFn: guardedFetch(this.loopback, TOKEN_MS),
      });
    } catch (error) {
      return fail(
        `${hostOf(row.address)} did not finish the sign-in: ${String((error as Error)?.message ?? error).slice(0, 300)}`,
      );
    }
    if (!kept.tokens || !flow.client) return fail(`${hostOf(row.address)} gave no token.`);
    const signedIn: SignedIn = {
      client: flow.client,
      ...(flow.own && { own: true }),
      tokens: kept.tokens,
      expiresAt: expiry(kept.tokens),
      redirectUrl: row.redirectUrl,
      ...(flow.discovery && { discovery: flow.discovery }),
    };
    const [saved] = await this.db
      .update(pluginSignIns)
      .set({ tokens: this.box.sealJson(signedIn) })
      .where(and(eq(pluginSignIns.id, id), isNull(pluginSignIns.tokens)))
      .returning({ id: pluginSignIns.id });
    return saved ? null : 'This sign-in has ended. Start it again.';
  }

  // How a person's sign-in stands, for the page that waits for it.
  async status(userId: string, id: string): Promise<{ state: 'waiting' | 'done' | 'failed'; error: string | null }> {
    const [row] = await this.db
      .select({ tokens: pluginSignIns.tokens, error: pluginSignIns.error, expiresAt: pluginSignIns.expiresAt })
      .from(pluginSignIns)
      .where(and(eq(pluginSignIns.id, id), eq(pluginSignIns.userId, userId)));
    if (!row) return { state: 'failed', error: 'This sign-in has ended. Start it again.' };
    if (row.tokens) return { state: 'done', error: null };
    if (row.error) return { state: 'failed', error: row.error };
    if (row.expiresAt.getTime() < Date.now())
      return { state: 'failed', error: 'The sign-in took too long. Start it again.' };
    return { state: 'waiting', error: null };
  }

  // A finished sign-in of the person's: its address and what it holds. `take`: it is used up (a new server or account
  // holds it now).
  async signedIn(userId: string, id: string, take = false): Promise<{ address: string; signedIn: SignedIn } | null> {
    const which = and(
      eq(pluginSignIns.id, id),
      eq(pluginSignIns.userId, userId),
      sql`${pluginSignIns.tokens} is not null`,
      sql`${pluginSignIns.expiresAt} > now()`,
    );
    const [row] = take
      ? await this.db.delete(pluginSignIns).where(which).returning()
      : await this.db.select().from(pluginSignIns).where(which);
    if (!row?.tokens) return null;
    return { address: row.address, signedIn: this.box.openJson<SignedIn>(row.tokens) };
  }

  seal(signedIn: SignedIn): string {
    return this.box.sealJson(signedIn);
  }

  // A sign-in as the SDK uses it while it reads a server, with nothing saved (a preview, or before Add).
  readAccess(signedIn: SignedIn): Access {
    const kept = { tokens: signedIn.tokens };
    const flow: Flow = { client: signedIn.client, ...(signedIn.discovery && { discovery: signedIn.discovery }) };
    return { headers: {}, auth: { ...provider(signedIn.redirectUrl, flow, kept), redirectToAuthorization: needed } };
  }

  // An account's sign-in for calls. The connection never holds the refresh token: each request asks for the current
  // token, refreshed under the account's lock when due, so one refresh token is used once. A token the server refuses
  // before it is due is refreshed once (the next call uses it); a sign-in the service no longer accepts marks the
  // account, and the person signs in again.
  async accountAccess(accountId: string): Promise<Access | null> {
    const first = await this.current(accountId);
    if (!first) return null;
    if (first.managed) {
      const { owner, id } = first.managed;
      return {
        headers: {},
        managed: async (signal, held, events) => {
          const now = await this.current(accountId);
          if (!now || now.dead || now.managed?.id !== id || now.managed.owner !== owner) throw new SignInNeeded();
          return this.managed.connect(
            owner,
            id,
            { authorization: `Bearer ${now.tokens.access_token}` },
            signal,
            held,
            async () => {
              const current = await this.current(accountId, true);
              if (current?.renewed) throw new SignInRenewed();
              if (!current || current.dead) throw new SignInNeeded();
              throw new Error('The sign-in service could not renew the sign-in');
            },
            events,
          );
        },
      };
    }
    const flow: Flow = { client: first.client, ...(first.discovery && { discovery: first.discovery }) };
    const sdk = provider(first.redirectUrl, flow, {});
    return {
      headers: {},
      auth: {
        ...sdk,
        tokens: async () => {
          const now = await this.current(accountId);
          if (!now || now.dead) return undefined;
          const { refresh_token: _kept, ...tokens } = now.tokens;
          return tokens;
        },
        saveTokens: () => {},
        // The server refused the token: refreshed now if the service still accepts the sign-in.
        redirectToAuthorization: async () => {
          const now = await this.current(accountId, true);
          if (!now || now.dead) throw new SignInNeeded();
          if (now.renewed) throw new SignInRenewed();
          throw new Error('The sign-in service could not renew the sign-in');
        },
      },
    };
  }

  async monitoringCredential(owner: string, id: string, accountId: string) {
    const saved = await this.current(accountId);
    return saved && !saved.dead && saved.managed?.owner === owner && saved.managed.id === id ? saved : null;
  }

  // An account's sign-in, refreshed first when its token is about to expire, or `force`. Under the account's lock,
  // short: the token request ends after 15 seconds. `dead`: the service no longer accepts it (the account is marked).
  // A refresh that fails otherwise (the service is down) keeps the token it had.
  private async current(
    accountId: string,
    force = false,
  ): Promise<(SignedIn & { dead?: boolean; renewed?: boolean }) | null> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`plugin-account:${accountId}`}))`);
      const [row] = await tx
        .select({ signIn: pluginAccounts.signIn, needsSignIn: pluginAccounts.needsSignIn })
        .from(pluginAccounts)
        .where(eq(pluginAccounts.id, accountId));
      if (!row?.signIn) return null;
      const signedIn = this.box.openJson<SignedIn>(row.signIn);
      if (row.needsSignIn) return { ...signedIn, dead: true };
      // Early by a minute, or by half its life for a token that lives less than two.
      const early = Math.min(REFRESH_EARLY_MS, (signedIn.tokens.expires_in ?? 120) * 500);
      const due = signedIn.expiresAt !== null && signedIn.expiresAt <= Date.now() + early;
      if (!force && !due) return signedIn;
      const dead = async () => {
        await tx.update(pluginAccounts).set({ needsSignIn: true }).where(eq(pluginAccounts.id, accountId));
        return { ...signedIn, dead: true };
      };
      const refreshToken = signedIn.tokens.refresh_token;
      if (!refreshToken) return force || (signedIn.expiresAt ?? 0) <= Date.now() ? dead() : signedIn;
      let discovery = signedIn.discovery;
      let tokens: StoredOAuthTokens;
      try {
        const route = signedIn.managed
          ? await this.managed.authorization(signedIn.managed.owner, signedIn.managed.id)
          : null;
        if (route && route.endpoint.origin !== discovery?.authorizationServerUrl) {
          discovery = await discoverOAuthServerInfo(route.endpoint, { fetchFn: route.request });
          if (
            discovery.authorizationServerUrl !== route.endpoint.origin ||
            discovery.resourceMetadata?.resource !== route.endpoint.href ||
            discovery.authorizationServerMetadata?.token_endpoint !== `${route.endpoint.origin}/token`
          )
            return signedIn;
        }
        tokens = await refreshAuthorization(
          discovery?.authorizationServerUrl ?? new URL('/', await this.addressOf(tx, accountId)),
          {
            ...(discovery?.authorizationServerMetadata && { metadata: discovery.authorizationServerMetadata }),
            clientInformation: signedIn.client,
            refreshToken,
            ...(discovery?.resourceMetadata?.resource && { resource: discovery.resourceMetadata.resource }),
            fetchFn: route?.request ?? guardedFetch(this.loopback, TOKEN_MS),
          },
        );
      } catch (error) {
        // Refused by the service: the sign-in is over. Anything else may pass.
        if (error instanceof OAuthError && REFUSED.has(error.code)) return dead();
        return signedIn;
      }
      const next: SignedIn = {
        ...signedIn,
        ...(discovery && { discovery }),
        tokens: { ...tokens, refresh_token: tokens.refresh_token ?? refreshToken },
        expiresAt: expiry(tokens),
      };
      await tx
        .update(pluginAccounts)
        .set({ signIn: this.box.sealJson(next), needsSignIn: false })
        .where(eq(pluginAccounts.id, accountId));
      return { ...next, renewed: true };
    });
  }

  private async addressOf(tx: Pick<Db, 'execute'>, accountId: string): Promise<string> {
    const { rows } = await tx.execute<{ address: string }>(
      sql`select s.address from plugin_servers s join plugin_accounts a on a.plugin_id = s.plugin_id where a.id = ${accountId}`,
    );
    return rows[0]?.address ?? '';
  }
}

const needed = () => {
  throw new SignInNeeded();
};

// What a service answers when it no longer accepts a sign-in.
const REFUSED = new Set<string>(['invalid_grant', 'invalid_client', 'unauthorized_client']);
