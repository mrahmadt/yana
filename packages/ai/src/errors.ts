export type AiErrorCode = 'auth' | 'not_found' | 'rate_limited' | 'network' | 'provider' | 'unsupported';

// A failure of a provider. Its message is a short sentence that is safe to show a person: it never holds a key, a
// token or anything that the provider sent back.
export class AiError extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AiError';
  }
}

// Google answers an unknown key with 400, and Anthropic an account without credit with 400.
const UNKNOWN_KEY = /API_KEY_INVALID|API key not valid/i;
const OUT_OF_CREDIT = /credit balance|insufficient_quota|quota/i;

// Codes of Node and undici for a connection that cannot be made, or that breaks.
const CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// Walks an error and its causes, at most a few levels deep. The AI SDK's error after its retries holds the last
// failure in `lastError`.
function* chain(error: unknown): Generator<Record<string, unknown>> {
  let current = error;
  for (let depth = 0; depth < 6 && isRecord(current); depth += 1) {
    yield current;
    current = current.lastError ?? current.cause;
  }
}

function isConnectionFailure(error: unknown): boolean {
  for (const current of chain(error)) {
    if (typeof current.code === 'string' && CONNECTION_CODES.has(current.code)) return true;
    if (current instanceof TypeError && /^(fetch failed|terminated)$/i.test(current.message)) return true;
  }
  return false;
}

function isTimeout(error: unknown): boolean {
  for (const current of chain(error)) {
    if (current.name === 'TimeoutError') return true;
  }
  return false;
}

// The error for an HTTP answer that is not a success. `text` is what the provider said; it is read only to tell kinds
// of failure apart and is never copied into the message.
export function httpError(status: number, text: string, label: string): AiError {
  if (status === 401 || status === 403 || (status === 400 && UNKNOWN_KEY.test(text))) {
    return new AiError('auth', `${label} did not accept the credentials. Check the API key, or sign in again.`);
  }
  if (status === 402 || ((status === 400 || status === 429) && OUT_OF_CREDIT.test(text))) {
    return new AiError('rate_limited', `${label} says the account is out of credit or quota.`);
  }
  if (status === 429) {
    return new AiError('rate_limited', `${label} is limiting requests. Try again in a moment.`);
  }
  if (status === 404) {
    return new AiError('not_found', `${label} did not find the model.`);
  }
  return new AiError('provider', `${label} returned an error (HTTP ${status}).`);
}

// Turns whatever a provider call threw into an AiError. It reads the status and body of an AI SDK error without
// keeping the error itself, which carries the request.
export function toAiError(error: unknown, label: string): AiError {
  if (error instanceof AiError) return error;
  for (const current of chain(error)) {
    if (typeof current.statusCode === 'number' && current.statusCode >= 400) {
      const text = [current.message, current.responseBody].filter((part) => typeof part === 'string').join('\n');
      return httpError(current.statusCode, text, label);
    }
  }
  if (isTimeout(error)) return new AiError('network', `${label} did not answer in time.`);
  if (isConnectionFailure(error)) return new AiError('network', `${label} could not be reached.`);
  return new AiError('provider', `${label} failed unexpectedly.`);
}
