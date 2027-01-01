import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import { REASONING_EFFORT_LEVELS, withOpenAiEffort } from './effort';
import { AiError, httpError, isRecord } from './errors';
import { getModelList, send } from './http';
import { type CallParams, withParams, withProviderOptions } from './middleware';
import type { AiOptions, ChatGptCredential, ChatGptTokens, ListedModel } from './types';

// OpenAI's sign-in for open-source apps (developers.openai.com/siwc/token-sharing-open-source, as the archive used it).
// OpenAI sends the browser back to an address on 127.0.0.1, which does not load on a server: the person copies it and
// pastes it back. A first sign-in registers the app with `dynamic_agent_client`, and OpenAI issues the client id that the
// connection uses from then on.
const AUTH_URL = 'https://auth.openai.com';
const API_URL = 'https://api.openai.com/v1';
const AUTHORIZE_PATH = '/api/accounts/authorize';
const TOKEN_PATH = '/api/accounts/oauth/token';
const JWKS_PATH = '/.well-known/jwks.json';
const CALLBACK_HOST = '127.0.0.1';
const CALLBACK_PATH = '/auth/callback';
const DYNAMIC_CLIENT_ID = 'dynamic_agent_client';
const SCOPES = ['openid', 'profile', 'email', 'offline_access', 'resource.invoke', 'chatgpt.tokens.use.direct'];
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const LABEL = 'ChatGPT';

// A sign-in that was started this long ago has expired.
const ATTEMPT_TTL_MS = 30 * 60_000;
// An access token is renewed when less than this is left of it.
const RENEW_BEFORE_MS = 60_000;
// OpenAI's answers to a renewal whose refresh token can no longer be used: the sign-in has ended.
const REFUSALS = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
  'invalid_client',
]);

const SIGN_IN_ENDED = 'The ChatGPT sign-in has ended. Sign in to ChatGPT again.';
const UNREADABLE = 'OpenAI sent an answer that could not be read. Start the sign-in again.';
const NOT_VERIFIED = "OpenAI's proof of the account did not check out. Start the sign-in again.";

// What a sign-in keeps between its start and its finish. None of it may be shown or logged.
export type ChatGptAttempt = {
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectUri: string;
  // The issued client id that a later sign-in to the same account continues with, or null for a first one.
  clientId: string | null;
  createdAt: string;
};

export type ChatGptSignInOptions = {
  // A stable id of this Yana installation, which OpenAI shows with the app.
  hostId?: string;
  appName?: string;
  // The client id of an earlier sign-in to the same account, and its email, to sign in to that account again.
  clientId?: string;
  loginHint?: string;
};

function randomValue(bytes: number): string {
  return randomBytes(bytes).toString('base64url');
}

export function startChatGptSignIn(opts: ChatGptSignInOptions = {}): { attempt: ChatGptAttempt; authorizeUrl: string } {
  const clientId = opts.clientId || null;
  const attempt: ChatGptAttempt = {
    state: randomValue(32),
    nonce: randomValue(32),
    codeVerifier: randomValue(64),
    // One of the dynamic and private ports, which no service is registered for.
    redirectUri: `http://${CALLBACK_HOST}:${randomInt(49_152, 65_536)}${CALLBACK_PATH}`,
    clientId,
    createdAt: new Date().toISOString(),
  };
  const query = new URLSearchParams({ client_id: clientId ?? DYNAMIC_CLIENT_ID });
  if (clientId === null) query.set('agent_name_hint', opts.appName ?? 'Yana');
  // OpenAI accepts the host's id only as a URN, and answers 400 to a bare UUID.
  const hostId = opts.hostId ?? randomUUID();
  query.set('ext_agent_host_id', hostId.startsWith('urn:uuid:') ? hostId : `urn:uuid:${hostId}`);
  if (opts.loginHint) query.set('login_hint', opts.loginHint);
  query.set('response_type', 'code');
  query.set('redirect_uri', attempt.redirectUri);
  query.set('scope', SCOPES.join(' '));
  query.set('resource', API_URL);
  query.set('state', attempt.state);
  query.set('nonce', attempt.nonce);
  query.set('code_challenge_method', 'S256');
  query.set('code_challenge', createHash('sha256').update(attempt.codeVerifier).digest('base64url'));
  return { attempt, authorizeUrl: `${AUTH_URL}${AUTHORIZE_PATH}?${query}` };
}

function notTheCallback(attempt: ChatGptAttempt): AiError {
  return new AiError(
    'auth',
    `This is not the address that the sign-in ended on. Copy the whole address of the page that did not load, which starts with ${attempt.redirectUri}, and paste it again.`,
  );
}

// The code of the pasted address and the client id that it is for, once the address is this sign-in's callback.
function callbackOf(attempt: ChatGptAttempt, pastedUrl: string): { code: string; clientId: string } {
  const text = pastedUrl.trim();
  if (!URL.canParse(text)) throw notTheCallback(attempt);
  const url = new URL(text);
  const state = url.searchParams.get('state');
  if (url.protocol !== 'http:' || url.hostname !== CALLBACK_HOST || url.pathname !== CALLBACK_PATH || !state) {
    throw notTheCallback(attempt);
  }
  if (state !== attempt.state || `${url.origin}${url.pathname}` !== attempt.redirectUri) {
    throw new AiError(
      'auth',
      'This address belongs to another sign-in to ChatGPT. Paste the address that this sign-in ended on, or start again.',
    );
  }
  const error = url.searchParams.get('error');
  if (error !== null) {
    throw new AiError(
      'auth',
      error === 'access_denied'
        ? "The sign-in was declined on OpenAI's page, so nothing was added."
        : 'The sign-in could not be finished. Start it again.',
    );
  }
  const code = url.searchParams.get('code');
  if (!code) throw notTheCallback(attempt);
  // A first registration's callback names the client id that OpenAI issued; a later one names none or the same one.
  const named = url.searchParams.get('client_id') || null;
  if (attempt.clientId === null) {
    if (named === null || named === DYNAMIC_CLIENT_ID) {
      throw new AiError('auth', 'OpenAI did not name the app that the sign-in registered. Start the sign-in again.');
    }
    return { code, clientId: named };
  }
  if (named !== null && named !== attempt.clientId) {
    throw new AiError('auth', 'The address is for another app than this sign-in. Start the sign-in again.');
  }
  return { code, clientId: attempt.clientId };
}

function form(fields: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
    redirect: 'error',
  };
}

function oauthErrorOf(json: unknown): string | undefined {
  const error = isRecord(json) ? json.error : undefined;
  const code = isRecord(error) ? error.code : error;
  return typeof code === 'string' ? code : undefined;
}

// The access and refresh tokens of a token answer, and when the access token runs out.
function tokensOf(json: unknown, receivedAt: number) {
  const body = isRecord(json) ? json : {};
  const { access_token: accessToken, refresh_token: refreshToken, expires_in: expiresIn } = body;
  if (
    typeof accessToken !== 'string' ||
    accessToken === '' ||
    typeof refreshToken !== 'string' ||
    refreshToken === '' ||
    typeof expiresIn !== 'number' ||
    !(expiresIn > 0)
  ) {
    throw new AiError('provider', UNREADABLE);
  }
  return { accessToken, refreshToken, expiresAt: receivedAt + Math.round(expiresIn * 1000) };
}

export async function finishChatGptSignIn(
  attempt: ChatGptAttempt,
  pastedUrl: string,
  options: AiOptions = {},
): Promise<ChatGptCredential> {
  if (Date.now() - Date.parse(attempt.createdAt) > ATTEMPT_TTL_MS) {
    throw new AiError('auth', 'This sign-in has expired. Start it again.');
  }
  const { code, clientId } = callbackOf(attempt, pastedUrl);
  const answer = await send(
    `${AUTH_URL}${TOKEN_PATH}`,
    form({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: attempt.codeVerifier,
      redirect_uri: attempt.redirectUri,
      resource: API_URL,
    }),
    'OpenAI',
    options,
  );
  const receivedAt = Date.now();
  if (answer.status === 429 || answer.status >= 500) throw httpError(answer.status, answer.text, 'OpenAI');
  if (!answer.ok) throw new AiError('auth', 'OpenAI refused the code of the sign-in. Start the sign-in again.');
  const body = isRecord(answer.json) ? answer.json : {};
  if (typeof body.id_token !== 'string' || typeof body.scope !== 'string') throw new AiError('provider', UNREADABLE);
  const identity = await identityOf(body.id_token, attempt.nonce, clientId, options);
  if (!body.scope.split(' ').includes(PLAN_SCOPE)) {
    throw new AiError(
      'auth',
      'The sign-in did not allow the use of the ChatGPT plan. Start again and allow it, or use an OpenAI API key.',
    );
  }
  return { provider: 'chatgpt', tokens: { clientId, ...identity, ...tokensOf(body, receivedAt) } };
}

// Who the account of an ID token is, once the token's signature, issuer, audience, times and nonce check out.
async function identityOf(idToken: string, nonce: string, clientId: string, options: AiOptions) {
  const jwks = createRemoteJWKSet(new URL(`${AUTH_URL}${JWKS_PATH}`), {
    ...(options.fetch && { [customFetch]: options.fetch }),
  });
  let payload: Record<string, unknown>;
  try {
    ({ payload } = await jwtVerify(idToken, jwks, {
      algorithms: ['RS256'],
      issuer: AUTH_URL,
      audience: clientId,
      requiredClaims: ['sub', 'exp', 'iat'],
      clockTolerance: 5,
    }));
  } catch {
    throw new AiError('auth', NOT_VERIFIED);
  }
  if (payload.nonce !== nonce || typeof payload.sub !== 'string' || payload.sub === '') {
    throw new AiError('auth', NOT_VERIFIED);
  }
  return { subject: payload.sub, email: typeof payload.email === 'string' && payload.email ? payload.email : null };
}

// Renewals under way or done, by a hash of the refresh token that each spends. OpenAI replaces the refresh token on each
// renewal and ends the sign-in when one is used twice, so concurrent calls share one renewal, and a finished one is kept
// until its access token runs out, for callers that still read the old credential.
const renewals = new Map<string, { tokens: Promise<ChatGptTokens>; expiresAt?: number }>();

function keyOf(refreshToken: string): string {
  return createHash('sha256').update(refreshToken).digest('hex');
}

// Tokens with an access token that has a minute or more left, renewed and saved through onCredentialChange when needed.
// Without onCredentialChange nothing could keep renewed tokens, so the stored ones are used as they are.
export async function freshChatGptTokens(tokens: ChatGptTokens, options: AiOptions = {}): Promise<ChatGptTokens> {
  const now = Date.now();
  for (const [key, renewal] of renewals) {
    if (renewal.expiresAt !== undefined && renewal.expiresAt <= now) renewals.delete(key);
  }
  const shared = renewals.get(keyOf(tokens.refreshToken));
  if (shared !== undefined) return shared.tokens;
  if (tokens.expiresAt - now >= RENEW_BEFORE_MS || options.onCredentialChange === undefined) return tokens;
  return renewOnce(tokens, options);
}

// The one renewal that spends the refresh token of `tokens`, started when no call has started it yet.
function renewOnce(tokens: ChatGptTokens, options: AiOptions): Promise<ChatGptTokens> {
  const key = keyOf(tokens.refreshToken);
  const shared = renewals.get(key);
  if (shared !== undefined) return shared.tokens;
  const renewal: { tokens: Promise<ChatGptTokens>; expiresAt?: number } = { tokens: renew(tokens, options) };
  renewals.set(key, renewal);
  renewal.tokens.then(
    (renewed) => {
      renewal.expiresAt = renewed.expiresAt;
    },
    () => renewals.delete(key),
  );
  return renewal.tokens;
}

// A fetch that sends every request with the access token. OpenAI can refuse an access token before its time is up: the
// request then goes once more, with renewed tokens, when they can be saved. What OpenAI answers to that one is the
// caller's to judge.
function tokenFetch(tokens: ChatGptTokens, options: AiOptions): typeof fetch {
  const base = options.fetch ?? fetch;
  let current = tokens;
  return async (input, init) => {
    const send = () => {
      const headers = new Headers(init?.headers);
      headers.set('authorization', `Bearer ${current.accessToken}`);
      return base(input, { ...init, headers });
    };
    const answer = await send();
    if (answer.status !== 401 || options.onCredentialChange === undefined) return answer;
    await answer.body?.cancel();
    current = await renewOnce(current, options);
    return send();
  };
}

async function renew(tokens: ChatGptTokens, options: AiOptions): Promise<ChatGptTokens> {
  // Nobody may abort a renewal once OpenAI may have replaced the tokens, so the caller's signal is not passed on.
  const answer = await send(
    `${AUTH_URL}${TOKEN_PATH}`,
    form({
      grant_type: 'refresh_token',
      client_id: tokens.clientId,
      refresh_token: tokens.refreshToken,
      resource: API_URL,
    }),
    'OpenAI',
    { fetch: options.fetch },
  );
  const receivedAt = Date.now();
  if (!answer.ok) {
    const code = oauthErrorOf(answer.json);
    if (answer.status < 500 && code !== undefined && REFUSALS.has(code)) throw new AiError('auth', SIGN_IN_ENDED);
    throw httpError(answer.status, answer.text, 'OpenAI');
  }
  const renewed = { ...tokens, ...tokensOf(answer.json, receivedAt) };
  // The spent refresh token is no good any more, so the new tokens are saved before anything uses them.
  await options.onCredentialChange?.({ provider: 'chatgpt', tokens: renewed });
  return renewed;
}

// The models of the plan, as OpenAI lists them for the access token: those meant for a model picker.
export async function listChatGptModels(tokens: ChatGptTokens, options: AiOptions): Promise<ListedModel[]> {
  const fresh = await freshChatGptTokens(tokens, options);
  const body = await getModelList(`${API_URL}/models`, {}, LABEL, { ...options, fetch: tokenFetch(fresh, options) });
  const models = isRecord(body) ? body.models : undefined;
  if (!Array.isArray(models)) throw new AiError('provider', 'OpenAI sent a model list that could not be read.');
  return models.flatMap((entry) => {
    if (!isRecord(entry) || entry.visibility !== 'list' || typeof entry.slug !== 'string' || entry.slug === '') {
      return [];
    }
    const name = typeof entry.display_name === 'string' && entry.display_name ? entry.display_name : entry.slug;
    // The plan names the effort presets of each model.
    const presets = entry.supported_reasoning_levels;
    const levels = Array.isArray(presets)
      ? REASONING_EFFORT_LEVELS.filter((level) => presets.some((preset) => isRecord(preset) && preset.effort === level))
      : undefined;
    return [{ id: entry.slug, name, contextWindow: null, ...(levels && { reasoningEffortLevels: levels }) }];
  });
}

// A plan takes function tools only in a namespace, and refuses a call of a namespaced tool that does not name it.
const NAMESPACE = { name: 'tools', description: 'Tools that you can use.' };

// What every request on a plan needs: OpenAI does not store it, the system prompt goes as a developer message, and
// there is no output limit, which a plan refuses.
function planParams(params: CallParams): CallParams {
  const { maxOutputTokens: _limit, ...rest } = withProviderOptions(params, 'openai', {
    store: false,
    systemMessageMode: 'developer',
  });
  return {
    ...rest,
    tools: rest.tools?.map((tool) =>
      tool.type === 'function'
        ? { ...tool, providerOptions: { ...tool.providerOptions, openai: { namespace: NAMESPACE } } }
        : tool,
    ),
    prompt: rest.prompt.map((message) =>
      message.role === 'assistant'
        ? {
            ...message,
            content: message.content.map((part) =>
              part.type === 'tool-call'
                ? {
                    ...part,
                    providerOptions: {
                      ...part.providerOptions,
                      openai: { ...part.providerOptions?.openai, namespace: NAMESPACE.name },
                    },
                  }
                : part,
            ),
          }
        : message,
    ),
  };
}

export async function chatGptLanguageModel(
  tokens: ChatGptTokens,
  modelId: string,
  options: AiOptions,
): Promise<LanguageModel> {
  const fresh = await freshChatGptTokens(tokens, options);
  const provider = createOpenAI({
    baseURL: API_URL,
    apiKey: fresh.accessToken,
    fetch: tokenFetch(fresh, options),
    // Measured with gpt-6.3-astra on 1 January 2027: after the first call of a reply, 97% of the input came from the
    // cache with this header and none without it.
    ...(options.session && { headers: { 'session-id': options.session } }),
  });
  return withParams(provider.responses(modelId), (params) =>
    withOpenAiEffort(planParams(params), options.reasoningEffort),
  );
}
