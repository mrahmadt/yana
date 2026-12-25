import type { Usage } from './ai';
import { AiError, httpError, isRecord, REFUSED, toAiError } from './errors';
import { readBytes, send } from './http';
import { KEY_PROVIDERS } from './providers';
import type { AiOptions, Credential } from './types';

// The largest video that Yana takes.
export const VIDEO_MAX_BYTES = 50 * 1024 * 1024;
const DOWNLOAD_MS = 120_000;

// `ratio`: its width divided by its height. `image`: the picture that it starts from.
export type VideoRequest = {
  prompt: string;
  seconds: number;
  ratio: number;
  image?: { bytes: Uint8Array; type: string };
};
// How a video is at its provider. `usd`: what the provider said it cost, as a decimal number in text.
export type VideoState =
  | { state: 'running' }
  | { state: 'failed'; message: string }
  | { state: 'done'; url: string; usage: Usage | null; usd: string | null };

// The providers whose video models Yana lists and calls.
export const makesVideos = (provider: string) => ['google', 'openrouter'].includes(provider);

function connection(credential: Credential) {
  const provider = KEY_PROVIDERS.find(({ id }) => id === credential.provider);
  if (!provider || 'tokens' in credential || !makesVideos(provider.id))
    throw new AiError('unsupported', 'This connection cannot make videos.');
  const key = credential.apiKey?.trim() ?? '';
  if (!key) throw new AiError('auth', `The ${provider.label} connection has no API key.`);
  const google = provider.id === 'google';
  return {
    google,
    label: provider.label,
    base: (provider.baseUrl ?? '').replace(/\/+$/, ''),
    headers: { ...(google ? { 'x-goog-api-key': key } : { authorization: `Bearer ${key}` }) } as Record<string, string>,
  };
}
type Connection = ReturnType<typeof connection>;

async function ask(
  { base, headers, label }: Connection,
  path: string,
  options: AiOptions,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const answer = await send(
    `${base}/${path}`,
    body === undefined
      ? { headers }
      : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) },
    label,
    options,
  );
  if (!answer.ok) {
    if ([400, 403, 422].includes(answer.status) && REFUSED.test(answer.text)) throw new AiError('refused', no(label));
    throw httpError(answer.status, answer.text, label);
  }
  if (!isRecord(answer.json)) throw new AiError('provider', `${label} sent an answer that could not be read.`);
  return answer.json;
}

const no = (label: string) => `${label} did not make this video because of its rules on what videos may show.`;

const nearest = <T>(offered: readonly T[], distance: (value: T) => number): T | undefined =>
  offered.reduce<T | undefined>(
    (best, value) => (best === undefined || distance(value) < distance(best) ? value : best),
    undefined,
  );
const nearestRatio = (offered: readonly string[], ratio: number) =>
  nearest(offered, (each) => {
    const [width = 1, height = 1] = each.split(':').map(Number);
    return Math.abs(Math.log(width / height / ratio));
  });
const strings = (value: unknown) =>
  (Array.isArray(value) ? value : []).filter((each): each is string => typeof each === 'string');
const numbers = (value: unknown) =>
  (Array.isArray(value) ? value : []).filter((each): each is number => typeof each === 'number');
// 720p, or the smallest above it, or the largest that there is: "768p", "2K".
const linesOf = (resolution: string) => Number.parseInt(resolution, 10) * (/k$/i.test(resolution) ? 540 : 1);
const resolutionOf = (offered: string[]) => {
  const sorted = [...offered].sort((a, b) => linesOf(a) - linesOf(b));
  return sorted.find((each) => linesOf(each) >= 720) ?? sorted.at(-1);
};

// Starts a video and gives the provider's id of it. It is asked for once: a provider may charge for a try whose answer
// was lost. The length and the shape are the nearest that the model offers.
export async function startVideo(
  credential: Credential,
  modelId: string,
  { prompt, seconds, ratio, image }: VideoRequest,
  options: AiOptions = {},
): Promise<string> {
  const to = connection(credential);
  const data = image && Buffer.from(image.bytes).toString('base64');
  let started: Record<string, unknown>;
  if (to.google)
    started = await ask(to, 'interactions', options, {
      model: modelId,
      input: data
        ? [
            { type: 'image', mime_type: image.type, data },
            { type: 'text', text: prompt },
          ]
        : prompt,
      background: true,
      store: true,
      response_format: {
        type: 'video',
        delivery: 'uri',
        duration: `${Math.min(10, Math.max(3, seconds))}s`,
        resolution: '720p',
        aspect_ratio: nearestRatio(['16:9', '9:16'], ratio),
      },
    });
  else {
    // A length or a shape that a model does not offer is refused, so its own are read first.
    const models = (await ask(to, 'videos/models', options)).data;
    const model = (Array.isArray(models) ? models : []).find((each) => isRecord(each) && each.id === modelId);
    if (!model) throw new AiError('not_found', `${to.label} no longer offers the model chosen for Videos.`);
    if (image && !strings(model.supported_frame_images).includes('first_frame'))
      throw new AiError(
        'unsupported',
        'The model chosen for Videos cannot start from a picture: the admin can choose another in the AI settings.',
      );
    const lengths = numbers(model.supported_durations).filter((each) => each > 0);
    started = await ask(to, 'videos', options, {
      model: modelId,
      prompt,
      duration: nearest(lengths, (each) => Math.abs(each - seconds)) ?? seconds,
      resolution: resolutionOf(strings(model.supported_resolutions)),
      aspect_ratio: nearestRatio(strings(model.supported_aspect_ratios), ratio),
      ...(data && {
        frame_images: [
          {
            type: 'image_url',
            image_url: { url: `data:${image.type};base64,${data}` },
            frame_type: 'first_frame',
          },
        ],
      }),
    });
  }
  if (typeof started.id !== 'string' || !started.id)
    throw new AiError('provider', `${to.label} did not say which video it started.`);
  return started.id;
}

const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

export async function videoState(credential: Credential, id: string, options: AiOptions = {}): Promise<VideoState> {
  const to = connection(credential);
  const job = await ask(to, `${to.google ? 'interactions' : 'videos'}/${encodeURIComponent(id)}`, options);
  const said = isRecord(job.usage) ? job.usage : {};
  if (job.status === 'completed') {
    const url = to.google
      ? (Array.isArray(job.steps) ? job.steps : [])
          .flatMap((step) => (isRecord(step) && Array.isArray(step.content) ? step.content : []))
          .find((part) => isRecord(part) && part.type === 'video')?.uri
      : strings(job.unsigned_urls)[0];
    if (typeof url !== 'string')
      return { state: 'failed', message: `${to.label} sent no video. It may not allow what was asked for.` };
    return {
      state: 'done',
      url,
      usage: to.google
        ? {
            input: count(said.total_input_tokens),
            output: count(said.total_output_tokens),
            cacheRead: null,
            cacheWrite: null,
            reasoning: null,
          }
        : null,
      usd:
        typeof said.cost === 'number' && Number.isFinite(said.cost) && said.cost >= 0
          ? said.cost.toFixed(12).replace(/\.?0+$/, '')
          : null,
    };
  }
  if (['failed', 'cancelled', 'expired', 'incomplete'].includes(String(job.status)))
    return {
      state: 'failed',
      message: REFUSED.test(JSON.stringify(job.error ?? ''))
        ? no(to.label)
        : `${to.label} could not make this video. It may not allow what was asked for.`,
    };
  return { state: 'running' };
}

// The finished video. The key goes only to the provider's own addresses, and not on to where one of them leads.
export async function fetchVideo(credential: Credential, url: string, options: AiOptions = {}): Promise<Buffer> {
  const to = connection(credential);
  const from = new URL(url);
  const own = new URL(to.base).hostname;
  if (from.protocol !== 'https:' || (from.hostname !== own && !from.hostname.endsWith(`.${own}`)))
    throw new AiError('provider', `${to.label} gave an address for the video that is not its own.`);
  const signal = AbortSignal.any([AbortSignal.timeout(DOWNLOAD_MS), ...(options.signal ? [options.signal] : [])]);
  const get = options.fetch ?? fetch;
  try {
    let response = await get(url, { headers: to.headers, redirect: 'manual', signal });
    const next = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    if (next) response = await get(new URL(next, url).toString(), { signal });
    if (!response.ok) throw httpError(response.status, '', to.label);
    return await readBytes(response, to.label, VIDEO_MAX_BYTES);
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    throw toAiError(error, to.label);
  }
}

// Yana is done with a video: Google stops making it (`stop`), or forgets the request that it kept. OpenRouter has
// neither.
export async function leaveVideo(
  credential: Credential,
  id: string,
  stop: boolean,
  options: AiOptions = {},
): Promise<void> {
  const to = connection(credential);
  if (!to.google) return;
  const path = `${to.base}/interactions/${encodeURIComponent(id)}`;
  if (stop) await send(`${path}/cancel`, { method: 'POST', headers: to.headers }, to.label, options);
  await send(path, { method: 'DELETE', headers: to.headers }, to.label, options);
}
