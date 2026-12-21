import { type LanguageModel, type LanguageModelMiddleware, wrapLanguageModel } from 'ai';
import { cleanError } from './errors';

type WrappableModel = Parameters<typeof wrapLanguageModel>[0]['model'];
export type CallParams = Parameters<NonNullable<LanguageModelMiddleware['transformParams']>>[0]['params'];

// A model whose every call is changed by `transform` before it is sent, for the options that a provider always needs.
export function withParams(model: WrappableModel, transform: (params: CallParams) => CallParams): LanguageModel {
  return wrapLanguageModel({ model, middleware: { transformParams: async ({ params }) => transform(params) } });
}

// The params with `values` set in the provider options under `key`, on top of what the caller set there.
export function withProviderOptions(params: CallParams, key: string, values: Record<string, unknown>): CallParams {
  const current = params.providerOptions?.[key] ?? {};
  return { ...params, providerOptions: { ...params.providerOptions, [key]: { ...current, ...values } as never } };
}

// Anthropic reads what a request starts with from its cache only when the request asks for caching; OpenAI and most
// other providers do so by themselves. Every request asks, because a chat sends the same start again with each
// message. The provider puts the mark at the end of what was sent and moves it on as the conversation grows.
export function withAnthropicCache(params: CallParams): CallParams {
  return withProviderOptions(params, 'anthropic', { cacheControl: { type: 'ephemeral' } });
}

// After output, a lost connection is an interrupted answer. Make the distinction inside the
// durable call: a replay of a failed step sees the error alone, without the preceding deltas.
// Track only the presence of output, including reasoning and unfinished tool input.
function guardProgress<T extends { type: string }>(stream: ReadableStream<T>) {
  const reader = stream.getReader();
  let started = false;
  return new ReadableStream<T>({
    async pull(controller) {
      try {
        const part = await reader.read();
        if (part.done) {
          controller.close();
          return;
        }
        const { type } = part.value;
        if (type === 'error' && started) throw new Error('Interrupted response');
        if (type !== 'stream-start' && type !== 'response-metadata' && type !== 'raw' && type !== 'error')
          started = true;
        controller.enqueue(part.value);
      } catch (error) {
        controller.error(started ? new Error('The model stopped after starting its answer.') : error);
        await reader.cancel().catch(() => {});
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

// A model whose failures hold nothing of what was sent: thrown, or as a stream's error part. Wrapped inside the durable
// wrapper, so that what a saved step keeps of a failure is already clean.
export function withCleanErrors(model: WrappableModel, protectProgress = false): LanguageModel {
  return wrapLanguageModel({
    model,
    middleware: {
      wrapGenerate: async ({ doGenerate }) => {
        try {
          return await doGenerate();
        } catch (error) {
          throw cleanError(error);
        }
      },
      wrapStream: async ({ doStream }) => {
        try {
          const result = await doStream();
          const stream = protectProgress ? guardProgress(result.stream) : result.stream;
          return {
            ...result,
            stream: stream.pipeThrough(
              new TransformStream({
                transform(part, controller) {
                  controller.enqueue(part.type === 'error' ? { ...part, error: cleanError(part.error) } : part);
                },
              }),
            ),
          };
        } catch (error) {
          throw cleanError(error);
        }
      },
    },
  });
}

// A model whose tool calls each have an id of their own in a reply: a call whose id was taken already (some providers
// give the same id again in a later model call, or after Keep going) gets the next free `<id>-2`, `<id>-3`. Wrapped
// around the durable wrapper, so that a recovered reply renames its saved calls in the same order. `taken`: the ids of
// the reply's calls so far; it grows with each call.
export function withOwnCallIds(model: WrappableModel, taken: Set<string>): LanguageModel {
  const fresh = (id: string) => {
    let shown = id;
    for (let n = 2; taken.has(shown); n++) shown = `${id}-${n}`;
    taken.add(shown);
    return shown;
  };
  return wrapLanguageModel({
    model,
    middleware: {
      wrapStream: async ({ doStream }) => {
        const result = await doStream();
        // The call that each id of this model call stands for: while its input comes, and once it was made.
        const open = new Map<string, string>();
        const made = new Map<string, string>();
        return {
          ...result,
          stream: result.stream.pipeThrough(
            new TransformStream({
              transform(part, controller) {
                if (part.type === 'tool-input-start') {
                  const shown = fresh(part.id);
                  open.set(part.id, shown);
                  controller.enqueue({ ...part, id: shown });
                } else if (part.type === 'tool-input-delta' || part.type === 'tool-input-end') {
                  controller.enqueue({ ...part, id: open.get(part.id) ?? part.id });
                } else if (part.type === 'tool-call') {
                  const shown = open.get(part.toolCallId) ?? fresh(part.toolCallId);
                  open.delete(part.toolCallId);
                  made.set(part.toolCallId, shown);
                  controller.enqueue({ ...part, toolCallId: shown });
                } else if (part.type === 'tool-result') {
                  controller.enqueue({ ...part, toolCallId: made.get(part.toolCallId) ?? part.toolCallId });
                } else controller.enqueue(part);
              },
            }),
          ),
        };
      },
    },
  });
}

// Calls `read` when the model's own tools (its web search or page reads) give it something, or it cites a source, as
// the stream comes and before any of Yana's tools of the same model call run: a recovered reply's replayed stream
// calls it at the same points.
export function withOwnReads(model: WrappableModel, read: () => void): LanguageModel {
  return wrapLanguageModel({
    model,
    middleware: {
      wrapStream: async ({ doStream }) => {
        const result = await doStream();
        return {
          ...result,
          stream: result.stream.pipeThrough(
            new TransformStream({
              transform(part, controller) {
                // A tool's result in a model's own stream is always of the provider's own tool.
                if (
                  part.type === 'source' ||
                  part.type === 'tool-result' ||
                  (part.type === 'tool-call' && part.providerExecuted)
                )
                  read();
                controller.enqueue(part);
              },
            }),
          ),
        };
      },
    },
  });
}
