import type { ChatTool, ImageRef, PdfRef } from '@app/ai';
import type {
  ChatMessage,
  MessageFile,
  PayAsk,
  PluginToolRelease,
  QuestionAnswer,
  ServerQuestion,
  ToolCall,
  VaultKeyAsk,
  VaultLoginAsk,
  VaultUse,
} from '@app/contracts';
import { say, type TextKey, type TextValues, type ValuesOf } from '@app/text';
import { z } from 'zod';
import type { BrowserStep, Payment } from '../computers/client';
import type { ServerAsks } from '../plugins/questions';
import { noteError } from '../quiet-errors';

// The line of a call that people see often, in English with its key and values. A rare line is a plain `summary`.
export function toolLine<K extends TextKey>(key: K, ...values: ValuesOf<K>) {
  const { message, textKey, textValues } = say(key, ...values);
  return { summary: message, summaryKey: textKey, ...(textValues && { summaryValues: textValues }) };
}

// What a tool did, for the model and for the page. `output` goes to the model only; `summary` is the line the page
// shows, written so that it never holds what was refused, such as a password.
export type ToolOutcome = {
  output: unknown;
  status: 'done' | 'failed';
  summary: string;
  // The key of `summary` and its values, for a common line (`toolLine`).
  summaryKey?: string;
  summaryValues?: TextValues;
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
  proposal?: ToolCall['proposal'];
  aboutYou?: ToolCall['aboutYou'];
  pluginSuggestion?: ToolCall['pluginSuggestion'];
  skillSuggestion?: ToolCall['skillSuggestion'];
  computer?: ToolCall['computer'];
  computerFile?: ToolCall['computerFile'];
  computerOffer?: true;
  computerNote?: ToolCall['computerNote'];
  screenPicture?: ToolCall['screenPicture'];
  plugin?: ToolCall['plugin'];
  pluginView?: ToolCall['pluginView'];
  ask?: ToolCall['ask'];
  video?: ToolCall['video'];
  // A picture that the call gives the model beside `output`: read when the request is sent, never kept as bytes. And
  // pictures of a PDF's pages, and a PDF as itself, the same way.
  image?: ImageRef;
  images?: ImageRef[];
  document?: PdfRef;
  // The login of the vault whose sign-in the person allowed on this call's card.
  allowedLogin?: string;
  // The files that a call of browser_act was let attach, each with its site: not asked for again in this reply.
  allowedUploads?: string[];
  // browser_act stopped before a press that pays: what it pays, and the step, for browser_pay.
  payment?: { payment: Payment; step: BrowserStep };
  // A device on the person's network whose certificate the browser does not trust: `allowed` once the person let it.
  certificate?: { url: string; key: string; changed?: true; allowed?: true };
  // The site a payment card was filled in on.
  cardOn?: string;
  // The call is not done: a server asks the person first, and `resume` goes on with the answers.
  asks?: ServerAsks;
};

// What a card asks: a tool's own approval, or a server's question.
export type AskedCall = NonNullable<ReturnType<NonNullable<RunTool['approval']>>> & { question?: ServerQuestion };

// A card for what only the person can give: a code, a key, a login, an answer, a step on the computer, a place.
export const onlyPerson = (ask: AskedCall) =>
  Boolean(
    ask.question || ask.keyAsk || ask.loginAsk || ask.codeAsk || ask.needsYou || ask.placeAsk || ask.cardAsk?.cvc,
  );

// The action in full, for Auto's safety check.
export const wholeOf = (ask: AskedCall) => ask.whole ?? [ask.action, ask.detail].filter(Boolean).join('. ');

// A tool of a reply, as the chat runs it. `pending` is the line the page shows while it runs.
export type RunTool = {
  description: string;
  input: z.ZodType;
  // The line while it runs, which may name what the call does.
  pending: string | ((input: unknown) => string);
  // The plugin whose tool this call uses, for the page.
  plugin?: (input: unknown) => ToolCall['plugin'];
  beforeApproval?: (input: unknown, callId: string, step: number) => Promise<ToolOutcome | null>;
  // Whether this call needs the person's approval, and what the card says. Null: it runs without asking. Written by code
  // from the call's input, never by the model, so the card shows what will really run. `action` completes
  // "{{name}} wants to …" and "Not allowed: …".
  // A plugin tool's card names its tool (`pluginToolId`), which "Always allow" sets to Allow; `again`: the tool is
  // allowed, and asks again after outside material. `call.outside`: whether the reply has read outside material before
  // this call; `call.always`: what the person chose "Always allow" for earlier in the reply, as `<tool>:<account id>`.
  approval?: (
    input: unknown,
    call?: { outside: boolean; always: ReadonlySet<string>; id?: string },
  ) => {
    action: string;
    detail?: string;
    keyAsk?: VaultKeyAsk;
    loginAsk?: VaultLoginAsk;
    codeAsk?: { host: string };
    cardAsk?: { host: string; reason: string; cvc: boolean };
    docAsk?: { host: string; reason: string };
    payAsk?: PayAsk;
    certAsk?: { host: string; changed?: true };
    needsYou?: true;
    placeAsk?: { name: string };
    pluginToolId?: string;
    pluginAccountId?: string;
    pluginRelease?: PluginToolRelease;
    onceOnly?: true;
    again?: true;
    // The card's button says Save.
    saves?: true;
    // A use of a vault item that "Always allow" can cover, with `again` as above; in `call.always` as `allowKey` gives it.
    vault?: { itemId: string; use: VaultUse };
    // The action in full for Auto's safety check, when `detail` may be cut or leave something out.
    whole?: string;
    // Told when the call runs without a card because the person chose Never ask.
    unasked?: () => void;
    // The tool the card is about when another tool calls it (`server_tool_use`): "Always allow" and an earlier Deny
    // count for it, not for the tool that called it.
    as?: string;
  } | null;
  completed?: (outcome: ToolOutcome) => void;
  // `signal`: aborts when the reply is stopped; `callId`: identifies a call across steps of the reply.
  // `show`: changes the line of a call that runs, as "Asking Travel…" once the call's input is known.
  run(
    input: unknown,
    context: { signal: AbortSignal; callId?: string; step?: number; show?: (summary: string) => void },
  ): Promise<ToolOutcome>;
  // Given what the call gave, outside its saved step (also when recovered work replays it): it may wait, as for the end
  // of a long command, and gives the call's result.
  follow?(outcome: ToolOutcome): Promise<ToolOutcome>;
  // Goes on with a call that ended with `asks`, by each question's key.
  resume?(
    input: unknown,
    asks: ServerAsks,
    answers: Record<string, QuestionAnswer>,
    context: { signal: AbortSignal; callId?: string },
  ): Promise<ToolOutcome>;
};

export const pendingLine = (tool: RunTool | undefined, input: unknown) =>
  !tool ? undefined : typeof tool.pending === 'string' ? tool.pending : tool.pending(input);

// The plugin of a call, as its line and card hold it.
export const pluginOf = (tool: RunTool | undefined, input: unknown) => {
  const plugin = tool?.plugin?.(input);
  return plugin && { plugin };
};

export function addSource(sources: ChatMessage['sources'], { url, title }: { url: string; title: string }) {
  if (sources.length < 20 && /^https?:\/\//i.test(url) && !sources.some((source) => source.url === url))
    sources.push({ url, title: title || url });
}

export const toolsTextOf = (tools: Record<string, RunTool>) =>
  Object.entries(tools)
    .map(([name, tool]) => JSON.stringify({ name, description: tool.description, schema: z.toJSONSchema(tool.input) }))
    .join('\n');

// How often one call may ask the person, one after another.
const QUESTION_ROUNDS_MAX = 5;

export const toolFailed = (output: unknown) =>
  Boolean(output && typeof output === 'object' && (output as ToolOutcome).status === 'failed');

// The same model/tool loop runs in chat and beside it. Keep the whole outcome for replay. The
// model only reads `output`, also when a recovered workflow has already executed the tool.
// Every text in a value, with `hide` applied.
export function hiddenIn(value: unknown, hide: (text: string) => string): unknown {
  if (typeof value === 'string') return hide(value);
  if (Array.isArray(value)) return value.map((one) => hiddenIn(one, hide));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, hiddenIn(one, hide)]));
  return value;
}

export function modelTools(
  tools: Record<string, RunTool>,
  options: {
    signal: AbortSignal;
    callsPerTurn: number;
    // Replies from before approval checks counted calls inside their saved steps.
    legacy?: boolean;
    approve?: (
      name: string,
      tool: RunTool,
      input: unknown,
      call: { id: string; step: number; ownRead: boolean },
    ) => Promise<{ allowed: true } | { allowed: false; result: ToolOutcome }>;
    // Asks the person what a call's server asked, and goes on with the call: outside its saved step, as `approve`.
    ask?: (name: string, tool: RunTool, input: unknown, asks: ServerAsks, callId: string) => Promise<ToolOutcome>;
    started?: (name: string) => void;
    // The line of a call that runs, changed by its tool.
    show?: (callId: string, summary: string) => void;
    running?: Set<Promise<unknown>>;
    outcomes?: Map<string, ToolOutcome & { name: string }>;
    forModelContent?: ChatTool['forModelContent'];
    read?: (outcome: ToolOutcome, name: string) => void;
    // Takes the space's vault values out of a text, in what every tool gives the model.
    hide?: (text: string) => string;
  },
): Record<string, ChatTool> {
  const { hide, forModelContent } = options;
  const offered: Record<string, ChatTool> = {};
  const callsInStep = new Map<number, number>();
  const overLimit = (name: string, { id, step }: { id: string; step: number }) => {
    const calls = (callsInStep.get(step) ?? 0) + 1;
    callsInStep.set(step, calls);
    if (calls <= options.callsPerTurn) return null;
    const outcome: ToolOutcome = {
      output: { error: `Only ${options.callsPerTurn} tool calls run in one step; this one did not run.` },
      status: 'failed',
      summary: 'Not run: too many calls at once',
    };
    options.outcomes?.set(id, { ...outcome, name });
    return outcome;
  };
  for (const [name, tool] of Object.entries(tools))
    offered[name] = {
      description: tool.description,
      input: tool.input,
      forModelContent:
        forModelContent && hide
          ? async (result) => {
              const content = await forModelContent(result);
              return content && { ...content, text: hide(content.text) };
            }
          : forModelContent,
      forModel: (result) => {
        const output = result && typeof result === 'object' && 'output' in result ? result.output : result;
        return hide ? hiddenIn(output, hide) : output;
      },
      completed(result) {
        if (!result || typeof result !== 'object' || !('output' in result)) return;
        tool.completed?.(result as ToolOutcome);
        options.read?.(result as ToolOutcome, name);
      },
      // This check wraps the durable step. Replaying a finished call still takes one slot.
      async approve(input, call) {
        if (options.legacy) return { allowed: true };
        const refusal = overLimit(name, call);
        if (refusal) return { allowed: false, result: refusal };
        const withheld = await tool.beforeApproval?.(input, call.id, call.step);
        if (withheld) {
          options.outcomes?.set(call.id, { ...withheld, name });
          return { allowed: false, result: withheld };
        }
        return options.approve ? options.approve(name, tool, input, call) : { allowed: true };
      },
      async follow(input, result, { id: callId }) {
        let outcome = result as ToolOutcome;
        if (tool.follow) {
          outcome = await tool.follow(outcome);
          if (outcome !== result) {
            if (hide) outcome = { ...outcome, output: hiddenIn(outcome.output, hide) };
            options.outcomes?.set(callId, { ...outcome, name });
          }
        }
        if (!outcome?.asks) return outcome;
        for (let round = 0; outcome.asks && options.ask && round < QUESTION_ROUNDS_MAX; round++)
          outcome = await options.ask(name, tool, input, outcome.asks, callId);
        if (outcome.asks)
          outcome = {
            output: { error: 'The server kept asking, so this call was ended.' },
            status: 'failed',
            summary: 'The server kept asking',
          };
        options.outcomes?.set(callId, { ...outcome, name });
        return outcome;
      },
      async run(input, { id: callId, step }) {
        if (options.legacy) {
          const refusal = overLimit(name, { id: callId, step });
          if (refusal) return refusal;
        }
        if (options.signal.aborted)
          return { output: { error: 'The reply was stopped, so this did not run.' }, status: 'failed', summary: '' };
        options.started?.(name);
        const show = options.show && ((summary: string) => options.show?.(callId, summary));
        const pending = tool.run(input, { signal: options.signal, callId, step, ...(show && { show }) });
        options.running?.add(pending);
        try {
          const ran = await pending;
          // Hidden before it is kept: the saved step is given to the model again as it is when a reply goes on.
          const outcome = hide ? { ...ran, output: hiddenIn(ran.output, hide) } : ran;
          options.outcomes?.set(callId, { ...outcome, name });
          return outcome;
        } catch (error) {
          // The model is told only that the call failed.
          if (!options.signal.aborted) noteError('tools', error);
          throw error;
        } finally {
          options.running?.delete(pending);
        }
      },
    };
  return offered;
}
