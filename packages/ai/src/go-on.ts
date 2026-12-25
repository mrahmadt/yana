import { type LanguageModel, type LanguageModelMiddleware, wrapLanguageModel } from 'ai';

type WrappableModel = Parameters<typeof wrapLanguageModel>[0]['model'];
type Result = Awaited<ReturnType<NonNullable<LanguageModelMiddleware['wrapStream']>>>;
type Part = Result['stream'] extends ReadableStream<infer P> ? P : never;
type Finish = Extract<Part, { type: 'finish' }>;
type Usage = Finish['usage'];

// What the model reads after its cut answer, before it goes on.
const goOnLine = (wrote: string, called: boolean) =>
  [
    'Your last message reached its length limit and was cut off.',
    called &&
      'The tool call in it was not done. Do it again in smaller parts: write a long file in several calls, each adding to it.',
    wrote
      ? `The person sees its text so far, which ends with ${JSON.stringify(wrote.slice(-60))}. Go on from exactly where it stopped, with the very next character, which is a space or a line break when a word or a line had just ended: do not repeat anything, and do not mention the cut.`
      : !called && 'Nothing of it reached the person. Answer now, with less thinking first.',
  ]
    .filter(Boolean)
    .join(' ');

const sum = (a: number | undefined, b: number | undefined) =>
  a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
const together = (a: Usage, b: Usage): Usage => ({
  ...b,
  inputTokens: {
    total: sum(a.inputTokens.total, b.inputTokens.total),
    noCache: sum(a.inputTokens.noCache, b.inputTokens.noCache),
    cacheRead: sum(a.inputTokens.cacheRead, b.inputTokens.cacheRead),
    cacheWrite: sum(a.inputTokens.cacheWrite, b.inputTokens.cacheWrite),
  },
  outputTokens: {
    total: sum(a.outputTokens.total, b.outputTokens.total),
    text: sum(a.outputTokens.text, b.outputTokens.text),
    reasoning: sum(a.outputTokens.reasoning, b.outputTokens.reasoning),
  },
});

// A model whose answer goes on when it was cut at its length limit, at most `times` in one call: it is asked again with
// what it wrote, and the caller sees one answer, whose usage is that of all its calls (`wentOn` is told). Yana's tool
// calls are held until the answer ends, and those of a cut one are dropped: the AI SDK does not run them, and the last
// is not whole. Wrapped around the durable wrapper, so that each asking is a saved step of its own, in the same order
// when a recovered reply replays them. When the next asking fails before it gave anything, the answer ends as cut.
export function withGoingOn(
  model: WrappableModel,
  times: number,
  wentOn: () => void,
  fatal: (error: unknown) => boolean,
): LanguageModel {
  return wrapLanguageModel({
    model,
    middleware: {
      wrapStream: async ({ doStream, params, model: inner }) => {
        const first = await doStream();
        let reader = first.stream.getReader();
        let cancelled = false;
        const run = async (send: (part: Part) => void) => {
          let wrote = '';
          let used: Usage | undefined;
          for (let asked = 0; ; asked++) {
            // Thinking waits for what it led to: a cut answer's last thinking led to nothing that is kept.
            let held: Part[] = [];
            let called = false;
            let gave = false;
            let finish: Finish | undefined;
            const open = new Set<string>();
            // The model's own tools (its web search), which are part of its answer: never held.
            const own = new Set<string>();
            const give = (part: Part) => {
              if (part.type === 'text-start') open.add(part.id);
              if (part.type === 'text-end') open.delete(part.id);
              send(part);
            };
            const release = () => {
              for (const each of held) give(each);
              held = [];
            };
            const read = async () => {
              for (;;) {
                const { done, value: part } = await reader.read();
                if (done) return;
                if (part.type === 'error' && asked > 0 && !gave) throw part.error;
                if (part.type === 'tool-input-start' && part.providerExecuted) own.add(part.id);
                if (part.type === 'finish') finish = part;
                else if (part.type === 'stream-start' || part.type === 'response-metadata') {
                  if (asked === 0) send(part);
                } else if (
                  part.type === 'tool-input-start' || part.type === 'tool-input-delta' || part.type === 'tool-input-end'
                    ? !own.has(part.id)
                    : part.type === 'tool-call' && !part.providerExecuted
                ) {
                  called = true;
                  held.push(part);
                } else if (called || part.type.startsWith('reasoning')) held.push(part);
                else {
                  release();
                  gave = true;
                  if (part.type === 'text-delta') wrote += part.delta;
                  give(part);
                }
              }
            };
            try {
              if (asked > 0) reader = (await inner.doStream(asking(wrote, before))).stream.getReader();
              await read();
            } catch (error) {
              if (asked === 0 || gave || params.abortSignal?.aborted || fatal(error)) throw error;
              return send(cutEnd as Finish);
            }
            // Stopped: the stream ended without its finish.
            if (!finish) return release();
            used = used ? together(used, finish.usage) : finish.usage;
            const cut = finish.finishReason.unified === 'length';
            if (!cut) release();
            for (const id of open) send({ type: 'text-end', id });
            const end: Finish = { ...finish, usage: used };
            if (!cut || asked === times || cancelled || params.abortSignal?.aborted) return send(end);
            cutEnd = end;
            before = called;
            wentOn();
          }
        };
        let cutEnd: Finish | undefined;
        let before = false;
        const asking = (wrote: string, called: boolean) => ({
          ...params,
          prompt: [
            ...params.prompt,
            ...(wrote.trim()
              ? [{ role: 'assistant' as const, content: [{ type: 'text' as const, text: wrote }] }]
              : []),
            {
              role: 'user' as const,
              content: [{ type: 'text' as const, text: goOnLine(wrote.trim() && wrote, called) }],
            },
          ],
        });
        return {
          ...first,
          stream: new ReadableStream<Part>({
            start(controller) {
              void run((part) => {
                if (!cancelled) controller.enqueue(part);
              }).then(
                () => !cancelled && controller.close(),
                (error) => !cancelled && controller.error(error),
              );
            },
            async cancel(reason) {
              cancelled = true;
              await reader.cancel(reason);
            },
          }),
        };
      },
    },
  });
}
