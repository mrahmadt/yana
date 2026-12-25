import { type Said, say } from '@app/text';
import { APICallError } from 'ai';

export type AiErrorCode =
  | 'auth'
  | 'not_found'
  | 'rate_limited'
  | 'network'
  | 'provider'
  | 'unsupported'
  // The provider would not make a picture or a video for what it would show.
  | 'refused'
  | 'context'
  // The model takes no pictures at all, as the provider said in so many words.
  | 'images'
  // The model takes no picture inside a tool's result.
  | 'tool_images'
  // The model takes no PDF as itself, in a message, or inside a tool's result.
  | 'pdf'
  | 'tool_pdf'
  // The request, or a picture or PDF in it, was refused for its size, or a PDF for its pages.
  | 'too_large';

// A refusal for what a picture or a video would show, in the words of OpenAI, Google and OpenRouter's hosts.
export const REFUSED = /moderation|safety|content.?policy|prohibited.?content|content.?filter|flagged/i;

// A failure of a provider. Its message is a short sentence that is safe to show a person: it never holds a key, a
// token or anything that the provider sent back. `said`: the same with its key, for a common failure.
export class AiError extends Error {
  readonly said: Said;
  constructor(
    readonly code: AiErrorCode,
    said: Said | string,
    // With `context`: the most input the model takes, in tokens, when the provider named it.
    readonly limit?: number,
  ) {
    super(typeof said === 'string' ? said : said.message);
    this.name = 'AiError';
    this.said = typeof said === 'string' ? { message: said } : said;
  }
  // The provider's HTTP status, when it answered with one.
  status?: number;
}

type Failure =
  | 'refusedKey'
  | 'noCredit'
  | 'limited'
  | 'slow'
  | 'unreachable'
  | 'chatTooLong'
  | 'noModel'
  | 'failed'
  | 'brokeOff';

// Whom a sentence is about: a provider's name, or words that have a text of their own.
const named = (label: string): Said | string =>
  label === SERVER ? say('providers.theServer') : label === PROVIDER ? say('providers.theProvider') : label;
export const SERVER = 'The server';
export const PROVIDER = 'The provider';

// One of the common failures of a provider, with its key.
export const failure = (key: Failure, label: string): Said => say(`providers.${key}`, { provider: named(label) });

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

// What a provider's refusal says of the pictures in a request. First, one that is too large, or too many of them
// (`size`): it says nothing of the model, and the pictures are not sent again. Then a picture that is damaged or of one
// format the model does not take: nothing (null). Only then the model's capability, in so many words: no picture
// input at all (`none`, the words of OpenRouter, Ollama, vLLM, OpenAI, LM Studio), or none in a tool's result
// (`tools`).
const PICTURE_WORDS = /image|picture|vision|multimodal/i;
const SIZE_OR_COUNT =
  /larger|bigger|exceed|too (large|big|many)|maximum|at most|more than|limit|dimensions?|resolution|\d+\s*(MB|KB|bytes|pixels|px)\b|file size|\bsize\b/i;
const DAMAGED_OR_FORMAT =
  /corrupt|invalid image|could not (process|decode|read)|unable to (process|decode|read)|image\/[a-z]|\b(png|jpe?g|webp|gif|heic|heif|format|mime)\b/i;
const NO_TOOL_PICTURES =
  /(image|picture)s? (are |is )?not (supported|allowed) (in|inside|within) (a )?(tool|function)[_ ]?(results?|messages?|outputs?|responses?|content)|(does not|doesn't|do not|cannot) (support|accept|take) (images?|pictures?) (in|inside|within) (a )?(tool|function)[_ ]?(results?|messages?|outputs?|responses?)|(tool|function)[_ ]?(results?|messages?|outputs?)( content)? (do(es)? not|cannot|can't) (support|contain|include) (images?|pictures?)|(image|picture) content is not supported in (tool|function)[_ ]?(results?|messages?)/i;
const TOOL_PLACE = /(tool|function)[_ ]?(results?|messages?|outputs?|responses?|content)/i;
const NO_PICTURES =
  /(does not|doesn't|do not|cannot) (support|accept|take) (image|vision)|image (input|content)s? (is |are )?not supported|(image|vision) (input )?(is |are )?not (supported|enabled)|no endpoints found that support image input|not a multimodal model|image_url is only supported by certain models|model does not support images/i;

export function pictureRefusal(text: string): 'none' | 'tools' | 'size' | null {
  if (!PICTURE_WORDS.test(text)) return null;
  if (SIZE_OR_COUNT.test(text)) return 'size';
  if (DAMAGED_OR_FORMAT.test(text)) return null;
  // Any refusal of pictures that names a tool's result is of those alone.
  if (NO_TOOL_PICTURES.test(text) || (TOOL_PLACE.test(text) && NO_PICTURES.test(text))) return 'tools';
  return NO_PICTURES.test(text) ? 'none' : null;
}

// The same for a PDF, named as one, as a document or as a file input: its size or pages first (`size`, nothing learned),
// a damaged one nothing, then no PDF at all (`none`) or none in a tool's result (`tools`).
const PDF_WORDS = /\bpdfs?\b|document|file input|file content|file part/i;
const PDF_DAMAGED =
  /corrupt|invalid (pdf|document|file)|could not (process|decode|read|parse)|unable to (process|decode|read|parse)|password|encrypted/i;
const NO_PDF =
  /(does not|doesn't|do not|cannot) (support|accept|take|read) (pdfs?|documents?|files?|file inputs?)|(pdfs?|documents?|files?|file inputs?|file content|file parts?) (input )?(is |are )?not (supported|enabled|allowed)|unsupported (file|document|content|mime) type|no endpoints found that support (pdf|file|document)/i;

export function pdfRefusal(text: string): 'none' | 'tools' | 'size' | null {
  if (!PDF_WORDS.test(text)) return null;
  if (
    SIZE_OR_COUNT.test(text) ||
    /pages?\b.{0,40}(too many|exceed|maximum|limit)|(too many|exceed|maximum|limit).{0,40}pages?/i.test(text)
  )
    return 'size';
  if (PDF_DAMAGED.test(text)) return null;
  if (TOOL_PLACE.test(text) && NO_PDF.test(text)) return 'tools';
  return NO_PDF.test(text) ? 'none' : null;
}

function pictureError(text: string, label: string): AiError | null {
  // A refusal that names a PDF is of PDFs, also when it says "file" beside "image".
  const named = /\bpdfs?\b|application\/pdf/i.test(text);
  const pdf = named || !PICTURE_WORDS.test(text) ? pdfRefusal(text) : null;
  if (pdf === 'none') return new AiError('pdf', `${label} says the model cannot read PDFs as they are.`);
  if (pdf === 'tools') return new AiError('tool_pdf', `${label} says the model cannot take a PDF in a tool's result.`);
  if (pdf === 'size') return new AiError('too_large', `${label} refused the PDFs as too large or too long.`);
  if (named) return null;
  const kind = pictureRefusal(text);
  if (kind === 'none') return new AiError('images', `${label} says the model cannot see pictures.`);
  if (kind === 'tools')
    return new AiError('tool_images', `${label} says the model cannot take a picture in a tool's result.`);
  if (kind === 'size') return new AiError('too_large', `${label} refused the pictures as too large or too many.`);
  return null;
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
  return Object.assign(classify(status, text, label), { status });
}

function classify(status: number, text: string, label: string): AiError {
  const pictures = status >= 400 && status < 500 && status !== 429 ? pictureError(text, label) : null;
  if (pictures) return pictures;
  const context = status !== 429 ? contextRefusal(text) : null;
  // A 413 is about the model's context only when it names a token limit; "Input too large" alone is the request's
  // size, so its pictures are not sent again.
  if (status === 413 && context?.limit === undefined)
    return new AiError('too_large', `${label} refused the request as too large.`);
  if (context) return new AiError('context', failure('chatTooLong', label), context.limit);
  if (status === 401 || status === 403 || (status === 400 && UNKNOWN_KEY.test(text))) {
    return new AiError('auth', failure('refusedKey', label));
  }
  if (status === 402 || ((status === 400 || status === 429) && OUT_OF_CREDIT.test(text))) {
    return new AiError('rate_limited', failure('noCredit', label));
  }
  if (status === 429) {
    return new AiError('rate_limited', failure('limited', label));
  }
  if (status === 404) {
    return new AiError('not_found', failure('noModel', label));
  }
  return new AiError('provider', say('providers.httpError', { provider: named(label), status }));
}

// Turns whatever a provider call threw into an AiError. It reads the status and body of an AI SDK error without
// keeping the error itself, which carries the request.
// What may be kept of a provider's failure, as a saved step keeps it: never the request it was sent (an
// APICallError holds the whole request, pictures included), and no long run of encoded data from its answer.
const scrub = (text: string) =>
  text
    .replace(/data:[\w/+.-]{1,80};base64,[A-Za-z0-9+/=]+/g, '[data]')
    .replace(/[A-Za-z0-9+/=]{200,}/g, '[data]')
    .slice(0, 4000);

export function cleanError(error: unknown): unknown {
  if (error instanceof AiError) return error;
  // Keep the connection classification across a saved call without carrying the nested error,
  // which can include the request. An HTTP response still takes precedence over its cause.
  const connection = [...chain(error)].find((item) => typeof item.code === 'string' && CONNECTION_CODES.has(item.code));
  const cause = connection ? { code: connection.code } : isTimeout(error) ? { name: 'TimeoutError' } : undefined;
  if (APICallError.isInstance(error))
    return new APICallError({
      message: scrub(error.message),
      url: error.url,
      requestBodyValues: {},
      statusCode: error.statusCode,
      responseHeaders: error.responseHeaders,
      responseBody: error.responseBody === undefined ? undefined : scrub(error.responseBody),
      isRetryable: error.isRetryable,
      cause,
    });
  // A streamed failure may be a plain object, as OpenRouter's: its message, or the whole of it, is what is kept.
  if (!(error instanceof Error)) {
    const inner = isRecord(error) && isRecord(error.error) ? error.error : undefined;
    const said = isRecord(error) ? (error.message ?? inner?.message) : error;
    const text = typeof said === 'string' ? said : isRecord(error) ? JSON.stringify(error) : String(error);
    // Its HTTP status, where it gives one, so that a refusal for size or length is known as one.
    const status = [error, inner]
      .flatMap((each) => (isRecord(each) ? [each.status, each.statusCode, each.code] : []))
      .map((value) => (typeof value === 'string' && /^\d{3}$/.test(value) ? Number(value) : value))
      .find((value): value is number => typeof value === 'number' && value >= 400 && value < 600);
    return Object.assign(new Error(scrub(text)), status === undefined ? {} : { statusCode: status });
  }
  const clean = Object.assign(new Error(scrub(error.message)), { name: error.name });
  const { statusCode, responseBody, code } = error as Error & Record<string, unknown>;
  return Object.assign(clean, {
    ...(cause && { cause }),
    ...(typeof statusCode === 'number' && { statusCode }),
    ...(typeof responseBody === 'string' && { responseBody: scrub(responseBody) }),
    ...(typeof code === 'string' && { code }),
  });
}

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
    if (context) return new AiError('context', failure('chatTooLong', label), context.limit);
    const pictures = text ? pictureError(text, label) : null;
    if (pictures) return pictures;
  }
  if (isTimeout(error)) return new AiError('network', failure('slow', label));
  if (isConnectionFailure(error)) return new AiError('network', failure('unreachable', label));
  return new AiError('provider', failure('failed', label));
}
