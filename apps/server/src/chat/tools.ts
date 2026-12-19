import type { ChatTool, ImageRef, PdfRef } from '@app/ai';
import type { ChatMessage, MessageFile, ToolCall } from '@app/contracts';
import { z } from 'zod';

// What a tool did, for the model and for the page. `output` goes to the model only; `summary` is the line the page
// shows, written so that it never holds what was refused, such as a password.
export type ToolOutcome = {
  output: unknown;
  status: 'done' | 'failed';
  summary: string;
  // Pages the call found or read, which the page links; a page read's link holds the page's first pictures.
  links?: { title: string; url: string; pictures?: { url: string; alt: string }[] }[];
  // A search's whole query, when `summary` holds only its start.
  // Kept for short queries too, so the page can tell which way the query reads.
  query?: string;
  // When the provider ran several searches in one call, all their queries in order.
  queries?: string[];
  // The person's file that the call read or handed back.
  file?: MessageFile;
  reminder?: ToolCall['reminder'];
  // A picture that the call gives the model beside `output`: read when the request is sent, never kept as bytes. And
  // pictures of a PDF's pages, and a PDF as itself, the same way.
  image?: ImageRef;
  images?: ImageRef[];
  document?: PdfRef;
};

// A tool of a reply, as the chat runs it. `pending` is the line the page shows while it runs.
export type RunTool = {
  description: string;
  input: z.ZodType;
  pending: string;
  completed?: (outcome: ToolOutcome) => void;
  // `signal`: aborts when the reply is stopped; `callId`: identifies a call across steps of the reply.
  run(input: unknown, context: { signal: AbortSignal; callId?: string; step?: number }): Promise<ToolOutcome>;
};

export function addSource(sources: ChatMessage['sources'], { url, title }: { url: string; title: string }) {
  if (sources.length < 20 && /^https?:\/\//i.test(url) && !sources.some((source) => source.url === url))
    sources.push({ url, title: title || url });
}

export const toolsTextOf = (tools: Record<string, RunTool>) =>
  Object.entries(tools)
    .map(([name, tool]) => JSON.stringify({ name, description: tool.description, schema: z.toJSONSchema(tool.input) }))
    .join('\n');

export const toolFailed = (output: unknown) =>
  Boolean(output && typeof output === 'object' && (output as ToolOutcome).status === 'failed');

// The same model/tool loop runs in chat and beside it. Keep the whole outcome for replay. The
// model only reads `output`, also when a recovered workflow has already executed the tool.
export function modelTools(
  tools: Record<string, RunTool>,
  options: {
    signal: AbortSignal;
    callsPerTurn: number;
    callId?: (step: number, id: string) => string;
    started?: (name: string) => void;
    running?: Set<Promise<unknown>>;
    outcomes?: Map<string, ToolOutcome & { name: string }>;
    forModelContent?: ChatTool['forModelContent'];
    read?: (outcome: ToolOutcome) => void;
  },
): Record<string, ChatTool> {
  const offered: Record<string, ChatTool> = {};
  for (const [name, tool] of Object.entries(tools))
    offered[name] = {
      description: tool.description,
      input: tool.input,
      forModelContent: options.forModelContent,
      forModel: (result) => (result && typeof result === 'object' && 'output' in result ? result.output : result),
      completed(result) {
        if (!result || typeof result !== 'object' || !('output' in result)) return;
        tool.completed?.(result as ToolOutcome);
        options.read?.(result as ToolOutcome);
      },
      async run(input, { id, step, ordinal }) {
        const callId = options.callId?.(step, id) ?? id;
        const finish = (outcome: ToolOutcome) => {
          options.outcomes?.set(callId, { ...outcome, name });
          return outcome;
        };
        if (ordinal > options.callsPerTurn)
          return finish({
            output: { error: `Only ${options.callsPerTurn} tool calls run in one step; this one did not run.` },
            status: 'failed',
            summary: 'Not run: too many calls at once',
          });
        if (options.signal.aborted)
          return { output: { error: 'The reply was stopped, so this did not run.' }, status: 'failed', summary: '' };
        options.started?.(name);
        const pending = tool.run(input, { signal: options.signal, callId, step });
        options.running?.add(pending);
        try {
          return finish(await pending);
        } finally {
          options.running?.delete(pending);
        }
      },
    };
  return offered;
}
