import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import {
  compatibleBody,
  explicitLevels,
  type ReasoningEffort,
  withAnthropicEffort,
  withAnthropicThinking,
  withOpenAiEffort,
} from './effort';
import { AiError, httpError, isRecord } from './errors';
import { getModelList, send } from './http';
import { withAnthropicCache, withParams, withProviderOptions } from './middleware';
import type { AiOptions, CopilotCredential, CopilotTokens, ListedModel } from './types';

// The values of Copilot Chat, the VS Code extension, as the archive took them from pi-ai 1.5.0. GitHub may stop
// accepting them at any time.
const GITHUB_URL = 'https://github.com';
const GITHUB_API_URL = 'https://api.github.com';
const INDIVIDUAL_API = 'https://api.individual.githubcopilot.com';
const COPILOT_DOMAIN = 'githubcopilot.com';
const CLIENT_ID = 'Iv1.b507a08c87ecfe98';
const SCOPE = 'read:user';
const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const API_VERSION = '2026-06-01';
const EDITOR_HEADERS = {
  'User-Agent': 'GitHubCopilotChat/0.35.0',
  'Editor-Version': 'vscode/1.107.0',
  'Editor-Plugin-Version': 'copilot-chat/0.35.0',
  'Copilot-Integration-Id': 'vscode-chat',
} as const;
const FORM_HEADERS = {
  accept: 'application/json',
  'content-type': 'application/x-www-form-urlencoded',
  'user-agent': EDITOR_HEADERS['User-Agent'],
};
const LABEL = 'GitHub Copilot';
const NO_COPILOT = 'This GitHub account has no Copilot subscription.';
const UNREADABLE = 'GitHub sent an answer that could not be read.';
// A Copilot token is renewed when less than this is left of it.
const RENEW_BEFORE_MS = 60_000;

export type CopilotAttempt = { deviceCode: string; intervalMs: number; expiresAt: string };

export type CopilotPoll =
  | { status: 'pending'; intervalMs: number }
  | { status: 'approved'; credential: CopilotCredential }
  | { status: 'failed'; message: string };

export async function startCopilotSignIn(
  options: AiOptions = {},
): Promise<{ attempt: CopilotAttempt; userCode: string; verificationUri: string; expiresAt: string }> {
  const answer = await send(
    `${GITHUB_URL}/login/device/code`,
    { method: 'POST', headers: FORM_HEADERS, body: new URLSearchParams({ client_id: CLIENT_ID, scope: SCOPE }) },
    'GitHub',
    options,
  );
  if (!answer.ok) throw httpError(answer.status, answer.text, 'GitHub');
  const body = isRecord(answer.json) ? answer.json : {};
  const { device_code: deviceCode, user_code: userCode, verification_uri: uri, expires_in: expiresIn } = body;
  // The person is sent only to an https address.
  const verificationUri = typeof uri === 'string' && URL.canParse(uri) && uri.startsWith('https://') ? uri : undefined;
  if (
    typeof deviceCode !== 'string' ||
    deviceCode === '' ||
    typeof userCode !== 'string' ||
    userCode === '' ||
    verificationUri === undefined ||
    typeof expiresIn !== 'number'
  ) {
    throw new AiError('provider', UNREADABLE);
  }
  // RFC 8628: a client that is not told how often it may poll waits 5 seconds between polls.
  const interval = typeof body.interval === 'number' && body.interval > 0 ? body.interval : 5;
  const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
  return { attempt: { deviceCode, intervalMs: interval * 1000, expiresAt }, userCode, verificationUri, expiresAt };
}

// Asks GitHub once whether the person has entered the code. GitHub answers every poll with 200, errors included. A
// pending answer carries the interval to wait before the next poll, longer after GitHub asked to slow down.
export async function pollCopilotSignIn(attempt: CopilotAttempt, options: AiOptions = {}): Promise<CopilotPoll> {
  if (Date.now() >= Date.parse(attempt.expiresAt)) {
    return { status: 'failed', message: 'The code has expired. Start the sign-in again.' };
  }
  const answer = await send(
    `${GITHUB_URL}/login/oauth/access_token`,
    {
      method: 'POST',
      headers: FORM_HEADERS,
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        device_code: attempt.deviceCode,
        grant_type: DEVICE_CODE_GRANT,
      }),
    },
    'GitHub',
    options,
  );
  if (!answer.ok) throw httpError(answer.status, answer.text, 'GitHub');
  const body = isRecord(answer.json) ? answer.json : {};
  if (typeof body.access_token === 'string' && body.access_token !== '') {
    return approved(body.access_token, options);
  }
  switch (body.error) {
    case 'authorization_pending':
      return { status: 'pending', intervalMs: attempt.intervalMs };
    case 'slow_down':
      return {
        status: 'pending',
        intervalMs:
          typeof body.interval === 'number' && body.interval > 0 ? body.interval * 1000 : attempt.intervalMs + 5000,
      };
    case 'expired_token':
      return { status: 'failed', message: 'The code has expired. Start the sign-in again.' };
    case 'access_denied':
      return { status: 'failed', message: 'The sign-in was declined on GitHub, so nothing was added.' };
    default:
      return { status: 'failed', message: 'GitHub refused the sign-in. Start it again.' };
  }
}

// The connection of an approved sign-in, once the account has Copilot and its login is known.
async function approved(githubToken: string, options: AiOptions): Promise<CopilotPoll> {
  let session: Required<CopilotTokens>;
  try {
    session = await exchange({ githubToken, login: '' }, options);
  } catch (error) {
    if (error instanceof AiError && error.code === 'auth') return { status: 'failed', message: NO_COPILOT };
    throw error;
  }
  const answer = await send(
    `${GITHUB_API_URL}/user`,
    {
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${githubToken}`,
        'user-agent': EDITOR_HEADERS['User-Agent'],
      },
    },
    'GitHub',
    options,
  );
  if (!answer.ok) throw httpError(answer.status, answer.text, 'GitHub');
  const login = isRecord(answer.json) ? answer.json.login : undefined;
  if (typeof login !== 'string' || login === '') throw new AiError('provider', UNREADABLE);
  return { status: 'approved', credential: { provider: 'github-copilot', tokens: { ...session, login } } };
}

// Whether a Copilot token may be sent to an address: only https hosts under githubcopilot.com, so that what GitHub says
// cannot send the token anywhere else.
function isCopilotHost(address: string): boolean {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return (
    url.protocol === 'https:' &&
    url.port === '' &&
    url.username === '' &&
    (url.hostname === COPILOT_DOMAIN || url.hostname.endsWith(`.${COPILOT_DOMAIN}`))
  );
}

// The Copilot API that a Copilot token is for: the token names its proxy as proxy-ep=proxy.<host>, and the API is
// api.<host>. Failing that, the address that GitHub sent with it, and then the API of individual accounts.
function apiUrlOf(token: string, endpointsApi: unknown): string {
  const proxy = /proxy-ep=([^;]+)/.exec(token)?.[1];
  if (proxy !== undefined && /^[a-z0-9.-]+$/i.test(proxy)) return `https://${proxy.replace(/^proxy\./, 'api.')}`;
  return typeof endpointsApi === 'string' ? endpointsApi.replace(/\/+$/, '') : INDIVIDUAL_API;
}

// Exchanges the GitHub token for a Copilot token. GitHub refuses one with 401, 403 or 404 to an account without Copilot
// and to a GitHub token that it no longer accepts.
async function exchange(tokens: CopilotTokens, options: AiOptions): Promise<Required<CopilotTokens>> {
  const answer = await send(
    `${GITHUB_API_URL}/copilot_internal/v2/token`,
    { headers: { accept: 'application/json', authorization: `Bearer ${tokens.githubToken}`, ...EDITOR_HEADERS } },
    'GitHub',
    options,
  );
  if ([401, 403, 404].includes(answer.status)) throw new AiError('auth', NO_COPILOT);
  if (!answer.ok) throw httpError(answer.status, answer.text, 'GitHub');
  const body = isRecord(answer.json) ? answer.json : {};
  if (typeof body.token !== 'string' || body.token === '' || typeof body.expires_at !== 'number') {
    throw new AiError('provider', UNREADABLE);
  }
  const apiUrl = apiUrlOf(body.token, isRecord(body.endpoints) ? body.endpoints.api : undefined);
  if (!isCopilotHost(apiUrl)) {
    throw new AiError('provider', 'GitHub named a Copilot address that is not a Copilot address.');
  }
  return { ...tokens, copilotToken: body.token, apiUrl, expiresAt: body.expires_at * 1000 };
}

// The tokens with a Copilot token exchanged anew, saved through onCredentialChange.
async function renew(tokens: CopilotTokens, options: AiOptions): Promise<Required<CopilotTokens>> {
  const renewed = await exchange(tokens, options);
  await options.onCredentialChange?.({ provider: 'github-copilot', tokens: renewed });
  return renewed;
}

// The tokens with a Copilot token that has a minute or more left, exchanged anew when needed.
export async function freshCopilotTokens(tokens: CopilotTokens, options: AiOptions): Promise<Required<CopilotTokens>> {
  const { copilotToken, apiUrl, expiresAt } = tokens;
  if (copilotToken && apiUrl && expiresAt && expiresAt - Date.now() >= RENEW_BEFORE_MS) {
    return { ...tokens, copilotToken, apiUrl, expiresAt };
  }
  return renew(tokens, options);
}

// A fetch that sends every request with the Copilot token. Copilot can refuse a token before the time that GitHub gave
// it is up: the request then goes once more, with a token exchanged anew. What Copilot answers to that one is the
// caller's to judge.
function tokenFetch(tokens: Required<CopilotTokens>, options: AiOptions): typeof fetch {
  const base = options.fetch ?? fetch;
  let current = tokens;
  return async (input, init) => {
    const send = () => {
      const headers = new Headers(init?.headers);
      headers.set('authorization', `Bearer ${current.copilotToken}`);
      return base(input, { ...init, headers });
    };
    const answer = await send();
    if (answer.status !== 401 && answer.status !== 403) return answer;
    await answer.body?.cancel();
    current = await renew(current, options);
    return send();
  };
}

// The Copilot APIs that a model can go to, by their paths under the Copilot API.
const COPILOT_APIS = { messages: '/v1/messages', responses: '/responses', chat: '/chat/completions' } as const;
type CopilotApi = keyof typeof COPILOT_APIS;

// The API of a model's family, as pi-ai sends it: Claude 4 and 5 to the Messages API; GPT, Grok, OSWE and MAI to the
// Responses API; every other model to the chat completions.
export function copilotApi(modelId: string): CopilotApi {
  if (/^claude-(haiku|sonnet|opus|fable)-[45]([.-]|$)/.test(modelId)) return 'messages';
  if (/^(gpt-|grok-|oswe|mai-)/.test(modelId)) return 'responses';
  return 'chat';
}

// What goes with every request to the Copilot API, beside the Copilot token.
const COPILOT_HEADERS = { ...EDITOR_HEADERS, 'X-GitHub-Api-Version': API_VERSION } as const;

// The effort levels that Copilot reports for a model. The Messages API takes neither none nor minimal, and a Claude
// model without thinking takes no effort there.
function copilotEfforts(modelId: string, supports: Record<string, unknown>): ReasoningEffort[] | undefined {
  const messages = copilotApi(modelId) === 'messages';
  if (supports.reasoning_effort === false || (messages && supports.thinking === false)) return [];
  const levels = explicitLevels(supports.reasoning_effort);
  return messages ? levels?.filter((level) => level !== 'none' && level !== 'minimal') : levels;
}

// The chat models that the account can pick: those that Copilot's own model picker shows, that call tools, that a policy
// does not hold back, and that the API of their family serves when the list names the APIs that serve them.
export async function listCopilotModels(tokens: CopilotTokens, options: AiOptions): Promise<ListedModel[]> {
  const fresh = await freshCopilotTokens(tokens, options);
  const body = await getModelList(`${fresh.apiUrl}/models`, COPILOT_HEADERS, LABEL, {
    ...options,
    fetch: tokenFetch(fresh, options),
  });
  const data = isRecord(body) ? body.data : undefined;
  if (!Array.isArray(data)) throw new AiError('provider', 'Copilot sent a model list that could not be read.');
  return data.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || entry.id === '' || !isRecord(entry.capabilities)) return [];
    const { type, supports, limits } = entry.capabilities;
    const policy = isRecord(entry.policy) ? entry.policy.state : undefined;
    const endpoints = Array.isArray(entry.supported_endpoints) ? entry.supported_endpoints : [];
    if (
      type !== 'chat' ||
      entry.model_picker_enabled !== true ||
      (isRecord(supports) && supports.tool_calls === false) ||
      (policy !== undefined && policy !== 'enabled') ||
      (endpoints.length > 0 && !endpoints.includes(COPILOT_APIS[copilotApi(entry.id)]))
    ) {
      return [];
    }
    // Copilot's prompt limit can be lower than its context window, and a prompt over it is refused.
    const window = isRecord(limits) ? (limits.max_prompt_tokens ?? limits.max_context_window_tokens) : undefined;
    const levels = copilotEfforts(entry.id, isRecord(supports) ? supports : {});
    return [
      {
        id: entry.id,
        name: typeof entry.name === 'string' && entry.name ? entry.name : entry.id,
        contextWindow: typeof window === 'number' && Number.isInteger(window) && window > 0 ? window : null,
        ...(levels && { reasoningEffortLevels: levels }),
        ...(isRecord(supports) && typeof supports.vision === 'boolean' && { vision: supports.vision }),
      },
    ];
  });
}

// Whether a request was made by the person or by the assistant on its own after a tool call, which Copilot asks in
// X-Initiator. It reads the last message of the body that the SDK package built.
function initiatorOf(body: unknown): 'user' | 'agent' {
  if (typeof body !== 'string') return 'user';
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return 'user';
  }
  const messages = isRecord(parsed) ? (parsed.messages ?? parsed.input) : undefined;
  const last = Array.isArray(messages) ? messages.at(-1) : undefined;
  if (!isRecord(last) || last.role !== 'user') return 'agent';
  // Anthropic's package puts the results of earlier tool calls and the person's new words in one message: the last
  // part says who asks.
  const toolResult = Array.isArray(last.content) && last.content.at(-1)?.type === 'tool_result';
  return toolResult ? 'agent' : 'user';
}

// Every request goes with the Copilot token in place of the package's key, and with Copilot Chat's headers.
function copilotFetch(tokens: Required<CopilotTokens>, options: AiOptions): typeof fetch {
  const send = tokenFetch(tokens, options);
  return (input, init) => {
    const headers = new Headers(init?.headers);
    headers.delete('x-api-key');
    for (const [name, value] of Object.entries(COPILOT_HEADERS)) headers.set(name, value);
    headers.set('X-Initiator', initiatorOf(init?.body));
    headers.set('Openai-Intent', 'conversation-edits');
    return send(input, { ...init, headers });
  };
}

export async function copilotLanguageModel(
  tokens: CopilotTokens,
  modelId: string,
  options: AiOptions,
): Promise<LanguageModel> {
  const fresh = await freshCopilotTokens(tokens, options);
  const send = copilotFetch(fresh, options);
  const effort = options.reasoningEffort;
  switch (copilotApi(modelId)) {
    case 'messages':
      // The package adds /messages to its address, and Copilot serves the Messages API under /v1. Thinking whose start
      // changed is left out, as at Anthropic: Copilot refuses no such request, but gives some models that thinking.
      return withParams(
        createAnthropic({ baseURL: `${fresh.apiUrl}/v1`, apiKey: '', fetch: send })(modelId),
        (params) => withAnthropicThinking(withAnthropicEffort(withAnthropicCache(params), modelId, effort), modelId),
      );
    case 'responses':
      return withParams(createOpenAI({ baseURL: fresh.apiUrl, apiKey: '', fetch: send }).responses(modelId), (params) =>
        withOpenAiEffort(withProviderOptions(params, 'openai', { store: false }), effort),
      );
    case 'chat':
      return createOpenAICompatible({
        name: 'github-copilot',
        baseURL: fresh.apiUrl,
        includeUsage: true,
        fetch: send,
        // Copilot's reasoning models take the reply limit as max_completion_tokens.
        transformRequestBody: ({ max_tokens: maxTokens, ...body }) =>
          compatibleBody(
            'github-copilot',
            effort,
            maxTokens === undefined ? body : { ...body, max_completion_tokens: maxTokens },
          ),
      })(modelId);
  }
}
