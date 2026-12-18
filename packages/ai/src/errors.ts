export type AiErrorCode =
  | 'auth'
  | 'not_found'
  | 'rate_limited'
  | 'network'
  | 'provider'
  | 'unsupported'
  | 'context'
  // The model does not take pictures, as the provider said in so many words.
  | 'images';

// A failure of a provider. Its message is a short sentence that is safe to show a person: it never holds a key, a
// token or anything that the provider sent back.
export class AiError extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string,
    // With `context`: the most input the model takes, in tokens, when the provider named it.
    readonly limit?: number,
  ) {
    super(message);
    this.name = 'AiError';
  }
}

// A refusal of a request because what was sent is more than the model takes. A rate, a quota or an output limit is not
// one, even when it speaks of tokens; a refusal that names the context and also counts the output is.
const RATE_OR_QUOTA = /per minute|per day|rate.?limit|quota|\bTPM\b|\bRPM\b|too many requests/i;
const CONTEXT_WORDS =
  /context.?length|context.?window|maximum context|max(imum)?_?context|context_length_exceeded|exceeds? the context|prompt is too long|input is too long|input.{0,20}too (long|large)|prompt.{0,20}too (long|large)|too many input tokens|request too large for model|maximum (input|prompt) (length|tokens)|reduce the length of the (messages|prompt)|input token count.{0,40}exceeds/i;
// A number tied to the context or the input: "maximum context length is 32768", "context window of 40960", "supports
// up to 40960 tokens of context", or the second number of "35000 tokens > 32768 maximum".
const LIMIT_PATTERNS = [
  /(?:maximum|max)\s*(?:context|input|prompt)[\s\w]{0,20}?(?:is|of|:)\s*(\d[\d,]{3,})/i,
  /context(?:\s+window|\s+length|\s+size)?\s*(?:is|of|:|=)\s*(\d[\d,]{3,})/i,
  /\d[\d,]{3,}\s*tokens?\s*>\s*(\d[\d,]{3,})\s*(?:maximum|max)/i,
  /(?:context|input|prompt)[^.]{0,40}?(?:supports?|allows?|limit(?:ed)? (?:of|to)|up to)\s+(\d[\d,]{3,})/i,
];

export function contextRefusal(text: string): { limit?: number } | null {
  if (RATE_OR_QUOTA.test(text) || !CONTEXT_WORDS.test(text)) return null;
  for (const pattern of LIMIT_PATTERNS) {
    const match = pattern.exec(text);
    const limit = match?.[1] ? Number.parseInt(match[1].replace(/,/g, ''), 10) : Number.NaN;
    if (limit >= 1024 && limit <= 10_000_000) return { limit };
  }
  return {};
}

// A refusal of a request because the model does not take pictures at all: the provider's words for unsupported image
// input (OpenRouter, Ollama, vLLM, OpenAI, LM Studio), never a picture's size, count or damage.
const IMAGE_REFUSAL =
  /(does not|doesn't|do not|cannot) (support|accept|take) (image|vision)|image (input|content)s? (is |are )?not supported|(image|vision) (input )?(is |are )?not (supported|enabled)|no endpoints found that support image input|not a multimodal model|image_url is only supported by certain models|model does not support images/i;

export function imageRefusal(text: string): boolean {
  return IMAGE_REFUSAL.test(text);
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
  if (status >= 400 && status < 500 && status !== 429 && imageRefusal(text))
    return new AiError('images', `${label} says the model cannot see pictures.`);
  const context = status !== 429 ? contextRefusal(text) : null;
  if (context) return new AiError('context', `${label} says the chat is too long for the model.`, context.limit);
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
  // A streamed failure has no status; its message may still say that the request was too long.
  for (const current of chain(error)) {
    const text = [current.message, current.responseBody].filter((part) => typeof part === 'string').join('\n');
    const context = text ? contextRefusal(text) : null;
    if (context) return new AiError('context', `${label} says the chat is too long for the model.`, context.limit);
    if (text && imageRefusal(text)) return new AiError('images', `${label} says the model cannot see pictures.`);
  }
  if (isTimeout(error)) return new AiError('network', `${label} did not answer in time.`);
  if (isConnectionFailure(error)) return new AiError('network', `${label} could not be reached.`);
  return new AiError('provider', `${label} failed unexpectedly.`);
}
