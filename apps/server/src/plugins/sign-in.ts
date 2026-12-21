import { randomUUID } from 'node:crypto';
import {
  auth,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  RegistrationRejectedError,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
} from '@modelcontextprotocol/client';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import type { Config } from '../config';
import type { Db } from '../db';
import { pluginAccounts, pluginSignIns } from '../db/schema';
import { RemoteAccessService } from '../remote/remote.service';
import type { SecretBox } from '../secret-box';
import { CONFIG, DB, SECRET_BOX } from '../tokens';
import { type Access, guardedFetch, ServerProblem, SignInNeeded } from './mcp';

// Where a service sends the person back after they signed in.
export const SIGN_IN_RETURN = '/api/plugins/oauth/callback';
// How long a sign-in waits for the person.
const SIGN_IN_MS = 10 * 60_000;
// A token refreshed this long before it expires.
const REFRESH_EARLY_MS = 60_000;

// What a sign-in on its way keeps: the client (registered, or the person's own app), the PKCE verifier and the
// discovery of the start, which the return is checked against.
type Flow = { client?: StoredOAuthClientInformation; verifier?: string; discovery?: OAuthDiscoveryState };

// An account the person signed in to: the client, its tokens and when the access token expires (ms), and the return
// address it was registered with.
export type SignedIn = {
  client: StoredOAuthClientInformation;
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
    return { url: `http://127.0.0.1:${this.config.PORT}${SIGN_IN_RETURN}`, paste: true };
  }

  // Starts a sign-in: registers Yana with the service unless the person brings their own app, and gives the link to
  // open. Throws a ServerProblem in plain words.
  async start(
    userId: string,
    address: string,
    own?: { id: string; secret?: string },
  ): Promise<{ id: string; link: string; paste: boolean }> {
    const id = randomUUID();
    const back = await this.returnAddress();
    const flow: Flow = own ? { client: { client_id: own.id, ...(own.secret && { client_secret: own.secret }) } } : {};
    const kept: { link?: string } = {};
    try {
      await auth(provider(back.url, flow, kept, id), { serverUrl: address, fetchFn: guardedFetch(this.loopback) });
    } catch (error) {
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
    if (!kept.link) throw new ServerProblem('signIn', `${hostOf(address)} did not give a sign-in page.`);
    await this.db.delete(pluginSignIns).where(lt(pluginSignIns.expiresAt, new Date()));
    await this.db.insert(pluginSignIns).values({
      id,
      userId,
      address,
      redirectUrl: back.url,
      flow: this.box.sealJson(flow),
      expiresAt: new Date(Date.now() + SIGN_IN_MS),
    });
    return { id, link: kept.link, paste: back.paste };
  }

  // The service sent the person back to `back` (or they pasted it): exchanges the code once. `userId`: only that
  // person's sign-in (a paste); the return itself carries no session. Returns why it failed, or null.
  async finish(back: URL, userId: string | null): Promise<string | null> {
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
    if (!row) return 'This sign-in has ended. Start it again.';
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
        fetchFn: guardedFetch(this.loopback),
      });
    } catch (error) {
      return fail(
        `${hostOf(row.address)} did not finish the sign-in: ${String((error as Error)?.message ?? error).slice(0, 300)}`,
      );
    }
    if (!kept.tokens || !flow.client) return fail(`${hostOf(row.address)} gave no token.`);
    const signedIn: SignedIn = {
      client: flow.client,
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

  // An account's sign-in for a call: refreshed first when its token is about to expire (under the account's lock),
  // and saved again whenever the SDK refreshes it. A refresh that fails marks the account: the person signs in again.
  async accountAccess(accountId: string): Promise<Access | null> {
    const signedIn = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`plugin-account:${accountId}`}))`);
      const [row] = await tx
        .select({ signIn: pluginAccounts.signIn })
        .from(pluginAccounts)
        .where(eq(pluginAccounts.id, accountId));
      if (!row?.signIn) return null;
      const current = this.box.openJson<SignedIn>(row.signIn);
      if (current.expiresAt === null || current.expiresAt > Date.now() + REFRESH_EARLY_MS) return current;
      if (!current.tokens.refresh_token) return current;
      const kept: { tokens?: StoredOAuthTokens; link?: string } = { tokens: current.tokens };
      const flow: Flow = { client: current.client, ...(current.discovery && { discovery: current.discovery }) };
      try {
        const result = await auth(provider(current.redirectUrl, flow, kept), {
          serverUrl: await this.addressOf(tx, accountId),
          fetchFn: guardedFetch(this.loopback),
        });
        if (result !== 'AUTHORIZED' || !kept.tokens || kept.tokens === current.tokens) throw new SignInNeeded();
      } catch {
        await tx.update(pluginAccounts).set({ needsSignIn: true }).where(eq(pluginAccounts.id, accountId));
        return current;
      }
      const next: SignedIn = { ...current, tokens: kept.tokens, expiresAt: expiry(kept.tokens) };
      await tx
        .update(pluginAccounts)
        .set({ signIn: this.box.sealJson(next), needsSignIn: false })
        .where(eq(pluginAccounts.id, accountId));
      return next;
    });
    if (!signedIn) return null;
    const kept = { tokens: signedIn.tokens };
    const flow: Flow = { client: signedIn.client, ...(signedIn.discovery && { discovery: signedIn.discovery }) };
    const sdk = provider(signedIn.redirectUrl, flow, kept);
    return {
      headers: {},
      auth: {
        ...sdk,
        // A refresh the SDK makes by itself (the server refused the token) is saved too.
        saveTokens: async (tokens) => {
          kept.tokens = tokens;
          await this.db
            .update(pluginAccounts)
            .set({ signIn: this.box.sealJson({ ...signedIn, tokens, expiresAt: expiry(tokens) }), needsSignIn: false })
            .where(eq(pluginAccounts.id, accountId));
        },
        // Asking for a new sign-in during a call: the person must sign in again.
        redirectToAuthorization: async () => {
          await this.db.update(pluginAccounts).set({ needsSignIn: true }).where(eq(pluginAccounts.id, accountId));
          throw new SignInNeeded();
        },
      },
    };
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
