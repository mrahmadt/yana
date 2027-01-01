import { createHmac, randomBytes } from 'node:crypto';
import {
  type PluginProgram,
  type PluginToolRelease,
  type QuestionAnswer,
  SERVER_TOOLS_FOUND_MAX,
  SERVER_TOOLS_PER_REPLY,
  type ServerQuestion,
  type ToolRule,
} from '@app/contracts';
import {
  type Client,
  type ElicitResult,
  isInputRequiredResult,
  ProtocolError,
  ProtocolErrorCode,
  UrlElicitationRequiredError,
} from '@modelcontextprotocol/client';
import { z } from 'zod';
import { cutOutput } from '../chat/cut-output';
import type { RequiredSkills } from '../chat/required-skills';
import { hiddenIn, pendingLine, type RunTool, type ToolOutcome, toolLine } from '../chat/tools';
import { hidden } from '../vault/tools';
import {
  type Access,
  canonical,
  connect,
  HELD_CALL_MS,
  type Held,
  MCP_TIMEOUT_MS,
  offeredName,
  problemOf,
  resultOf,
  SignInRenewed,
  toolInput,
} from './mcp';
import { endedOf, programProblem } from './program';
import { answerFor, questionOf, type ServerAsks, typedIn } from './questions';
import { fitsView, readView, type ViewPage } from './views';

// An account a reply may use a tool on, with the tool's rule there when the reply began.
export type ChoiceAccount = { id: string; label: string; rule: ToolRule; onceOnly?: true; release?: PluginToolRelease };

// A server tool as a reply offers it, saved with the reply's choices so that a recovered reply offers the same tools
// and asks for the same calls: the accounts it may use and its rules on them are the ones when the reply began.
// Replies from before accounts saved one `rule` and no accounts: only a single account is unambiguous.
export type ServerChoice = {
  // Missing on choices saved before the pre-approval skill checkpoint.
  checkSkills?: true;
  release?: PluginToolRelease;
  name: string;
  toolId: string;
  pluginId: string;
  plugin: string;
  tool: string;
  hash: string;
  rule?: ToolRule;
  readOnly?: boolean;
  accounts?: ChoiceAccount[];
  // A call names its account, even when only one labeled account is usable.
  several?: boolean;
};

// The account that a call used (null: in a reply from before accounts), and whether its server refused the key.
export type NotedAccount = { id: string | null; badKey?: boolean };

// Where a call goes: a server's address and what proves who calls, or a program.
export type Reached = {
  address: string;
  access: Access;
  program?: PluginProgram | null;
  configurationVersion?: string;
};

// What a call's view shows, to keep with the reply.
export type KeptView = {
  pluginId: string;
  accountId: string | null;
  tool: string;
  page: ViewPage;
  input: Record<string, unknown>;
  result: Record<string, unknown>;
};

// Above SERVER_TOOLS_PER_REPLY, a reply offers these two instead of the server tools: one finds tools, one calls one.
export const FIND_TOOL = 'server_tools_find';
export const USE_TOOL = 'server_tool_use';
// The most tools one search gives.
const FOUND_PER_SEARCH = 8;

// The tools a reply offers, from the assistant's usable server tools (by slug, then name): at most
// SERVER_TOOLS_FOUND_MAX, each under a name unique in the reply.
export function chooseServerTools(
  rows: {
    id: string;
    pluginId: string;
    plugin: string;
    slug: string;
    name: string;
    hash: string;
    release?: PluginToolRelease;
    readOnly: boolean;
    accounts: ChoiceAccount[];
    several: boolean;
  }[],
): ServerChoice[] {
  const chosen: ServerChoice[] = [];
  const names = new Set<string>();
  for (const row of rows) {
    if (chosen.length >= SERVER_TOOLS_FOUND_MAX) break;
    let name = offeredName(row.slug, row.name);
    for (let n = 2; names.has(name); n++) name = `${offeredName(row.slug, row.name).slice(0, 60)}_${n}`;
    names.add(name);
    chosen.push({
      checkSkills: true,
      ...(row.release && { release: row.release }),
      name,
      toolId: row.id,
      pluginId: row.pluginId,
      plugin: row.plugin,
      tool: row.name,
      hash: row.hash,
      readOnly: row.readOnly,
      accounts: row.accounts,
      ...(row.several && { several: true }),
    });
  }
  return chosen;
}

// The argument that names the account, when a tool may use two or more: `account`, unless the tool takes an argument
// of that name itself.
export const accountArgument = (schema: Record<string, unknown> | undefined) => {
  const properties = schema?.properties;
  return properties && typeof properties === 'object' && 'account' in properties ? 'yana_account' : 'account';
};

// The tool's schema with the account argument added: required, one of the labels.
export function withAccount(schema: Record<string, unknown>, key: string, labels: string[]): Record<string, unknown> {
  const properties = (schema.properties && typeof schema.properties === 'object' ? schema.properties : {}) as Record<
    string,
    unknown
  >;
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  return {
    ...schema,
    type: 'object',
    properties: {
      ...properties,
      [key]: { type: 'string', enum: labels, description: 'The account to use, by its label.' },
    },
    required: [...required, key],
  };
}

const failed = (error: string, summary: string): ToolOutcome => ({ output: { error }, status: 'failed', summary });

const VERIFY_WRITE =
  'If unclear, check the original account with a read-only tool if available. A missing result alone does not prove failure. If still unsure, say so without suggesting a retry and continue independent work.';
const CHECK_WRITE = `This action may have gone through. Do not repeat it. ${VERIFY_WRITE}`;

// A short view of a call's input for the card.
const shownInput = (input: unknown) => {
  const text = JSON.stringify(input ?? {});
  return text.length > 2_000 ? `${text.slice(0, 2_000)}…` : text;
};

// The reply's tools for its chosen server tools. `definitions`: the saved description and schema of each tool by its
// id (a tool removed since the reply began has none: it is still offered, so the list stays the same, and its call
// says it is gone). `account`: the address and key of an account, only while the plugin is the person's and the
// assistant's. With two or more assigned accounts, a call names one by its label.
// A call asks the person first, unless its tool is allowed on that account (by its rule, or "Always allow" earlier in
// the reply) and either says it only reads or comes before any outside material: after that, an allowed tool asks
// again. Connections are made per account when a call first needs one, and closed after the reply. Above
// SERVER_TOOLS_PER_REPLY choices, the model finds them with FIND_TOOL and calls them with USE_TOOL, each call as the
// tool's own would run.
export function serverRunTools(options: {
  choices: ServerChoice[];
  // Only the same task inherits unresolved changes. Never use the shortened, redacted card text to match them.
  writes?: { secret: string; scope: string; uncertain?: string[] };
  skills?: RequiredSkills;
  definitions: Map<
    string,
    { description: string; schema: Record<string, unknown>; hash?: string; view?: string | null }
  >;
  account: (
    pluginId: string,
    accountId: string | null,
    choice: ServerChoice,
    offered: Pick<ChoiceAccount, 'rule' | 'onceOnly' | 'release'>,
  ) => Promise<Reached | null>;
  // Starts a program and connects to it. Its account's headers are its variables.
  program?: (server: Reached, name: string, options: { signal: AbortSignal; held?: Held }) => Promise<Client>;
  noted: (pluginId: string, error: string | null, of?: string, account?: NotedAccount) => Promise<unknown>;
  allowLoopback: boolean;
  maxChars: () => number;
  used: (text: string) => void;
  // What is taken out of whatever tools give the reply's model. What the person types for a server joins it.
  secrets?: string[];
  // Asks the person what a server asks while it holds a call open. Without it, servers are not told that Yana takes
  // questions.
  held?: (
    question: ServerQuestion,
    call: { tool: string; callId: string; signal: AbortSignal },
  ) => Promise<QuestionAnswer>;
  // Keeps the view of a call and gives its id. Without it, no view is read.
  keepView?: (view: KeptView) => Promise<string>;
  // `own`: every tool by its name, also when `tools` offers the finder in their place.
}): { tools: Record<string, RunTool>; own: Record<string, RunTool>; close: () => Promise<void> } {
  const connections = new Map<string | symbol, Promise<Client>>();
  const secrets = options.secrets ?? [];
  const uncertain = new Set(options.writes?.uncertain);
  const writeKey = options.writes?.secret ?? randomBytes(32);
  // A saved result is replayed without entering perform.
  const completed = (outcome: ToolOutcome) => {
    if (outcome.plugin?.uncertain) uncertain.add(outcome.plugin.uncertain);
  };
  // The call that runs on each connection (a reply runs one at a time), for the questions its server asks meanwhile.
  const running = new Map<string | symbol, (params: unknown, signal: AbortSignal) => Promise<ElicitResult>>();
  const connection = (key: string | symbol, server: Reached, name: string, signal: AbortSignal) => {
    let open = connections.get(key);
    if (!open) {
      const held: Held | undefined =
        options.held && (async (params, asking) => (await running.get(key)?.(params, asking)) ?? { action: 'cancel' });
      if (!server.program) open = connect(server.address, server.access, options.allowLoopback, signal, held);
      else if (options.program) open = options.program(server, name, { signal, ...(held && { held }) });
      else throw new Error('Programs cannot run here');
      connections.set(key, open);
      open.catch(() => connections.delete(key));
    }
    return open;
  };
  const tools: Record<string, RunTool> = {};
  for (const choice of options.choices) {
    // A definition accepted since the reply began is not the one it offered: the tool counts as gone.
    const saved = options.definitions.get(choice.toolId);
    const definition = saved && (!saved.hash || saved.hash === choice.hash) ? saved : undefined;
    const accounts: (ChoiceAccount | { id: null; label: string; rule: ToolRule; onceOnly?: never; release?: never })[] =
      choice.accounts ?? [{ id: null, label: '', rule: choice.rule ?? 'ask' }];
    const several = accounts.length > 1 || choice.several === true;
    const key = accountArgument(definition?.schema);
    const labels = accounts.map((account) => account.label);
    const input = !definition
      ? z.object({})
      : several
        ? toolInput(withAccount(definition.schema, key, labels), { [key]: z.enum(labels) })
        : toolInput(definition.schema);
    // The account a call names (the only one, with one), and the call's own arguments.
    const which = (raw: unknown) => {
      const args = { ...((raw ?? {}) as Record<string, unknown>) };
      if (!several) return { account: accounts[0], args };
      const label = args[key];
      delete args[key];
      return { account: accounts.find((account) => account.label === label), args };
    };
    const label = `${choice.tool} of ${choice.plugin}`;
    const plugin = (args: unknown) => ({
      id: choice.pluginId,
      name: choice.plugin,
      ...(choice.readOnly ? { reads: true as const } : { did: hidden(shownInput(args), secrets).slice(0, 500) }),
    });
    const identity = (account: string | null, args: unknown) =>
      createHmac('sha256', writeKey)
        .update(canonical(['plugin-write', options.writes?.scope, choice.pluginId, choice.tool, account, args]))
        .digest('hex');
    const description = `${choice.plugin}: ${definition?.description || choice.tool}`;
    tools[choice.name] = {
      description: several
        ? `${description}\nAccounts: ${labels.join(', ')}. Name the one to use in "${key}"; there is no default.`
        : description,
      input,
      pending: `Using ${label}…`,
      // A call can finish at the skill or approval check. Only perform can say that a change ran.
      plugin: (raw) => ({ ...plugin(which(raw).args), ...(!choice.readOnly && { skipped: true as const }) }),
      completed,
      beforeApproval: async (raw, callId, step) => {
        const { account, args } = which(raw);
        if (!choice.readOnly && account && uncertain.size && uncertain.has(identity(account.id, args)))
          return {
            output: { error: `This repeat was blocked. ${CHECK_WRITE}` },
            status: 'failed',
            ...toolLine('toolLines.pluginRepeat', { name: choice.plugin }),
          };
        if (!options.skills || !choice.checkSkills) return null;
        return options.skills.before(
          choice.pluginId,
          callId,
          async () =>
            !!(definition && account && (await options.account(choice.pluginId, account.id, choice, account))),
          step,
        );
      },
      approval: (raw, call) => {
        const { account, args } = which(raw);
        if (!account || !definition) return null;
        const allowed =
          !account.onceOnly &&
          (account.rule === 'allow' || call?.always.has(`${choice.name}:${account.id ?? ''}`) === true);
        if (allowed && (choice.readOnly || call?.outside === false)) return null;
        return {
          action: several ? `use ${label} (${account.label})` : `use ${label}`,
          detail: shownInput(args),
          whole: `Use the tool ${label}${several ? ` (${account.label})` : ''} with ${JSON.stringify(args)}`,
          pluginToolId: choice.toolId,
          ...((account.release ?? choice.release) && { pluginRelease: account.release ?? choice.release }),
          ...(account.onceOnly && { onceOnly: true as const }),
          ...(account.id && { pluginAccountId: account.id }),
          ...(allowed && { again: true as const }),
        };
      },
      run: (raw, context) => perform(raw, context),
      resume: (raw, asks, answers, context) => perform(raw, context, { asks, answers }),
    };
    // The call itself: a first time, or again with the answers to what its server asked.
    const perform = async (
      raw: unknown,
      { signal, callId }: { signal: AbortSignal; callId?: string },
      given?: { asks: ServerAsks; answers: Record<string, QuestionAnswer> },
    ): Promise<ToolOutcome> => {
      if (!definition)
        return failed(`${label} was removed from your tools. Go on without it.`, `${label} is no longer available`);
      const { account, args } = which(raw);
      if (!account)
        return failed(
          `Name one of these accounts of ${choice.plugin} in "${key}": ${labels.join(', ')}.`,
          `${label}: no such account`,
        );
      const shown = several ? `${label} (${account.label})` : label;
      const who = several ? `${choice.plugin} (${account.label})` : choice.plugin;
      const server = await options.account(choice.pluginId, account.id, choice, account);
      if (!server)
        return failed(
          `${several ? `The account ${account.label} of ${choice.plugin}` : choice.plugin} was removed, or it is no longer given to you. Go on without it.`,
          `${shown} is no longer available`,
        );
      const withheld = await options.skills?.verify(choice.pluginId, callId);
      if (withheld) return withheld;
      const managed = server.address.startsWith('managed:');
      const opened = managed ? Symbol() : (account.id ?? choice.pluginId);
      // What the person did with the server's questions, which is all the model learns of them.
      let person: 'answered' | 'declined' | 'cancelled' | undefined;
      const said = (question: ServerQuestion, answer: QuestionAnswer) => {
        secrets.push(...typedIn(question, answer).filter((each) => !secrets.includes(each)));
        if (answer.action !== 'accept') person = answer.action === 'decline' ? 'declined' : 'cancelled';
        else person ??= 'answered';
      };
      for (const { key: each, question } of given?.asks.requests ?? [])
        said(question, given?.answers[each] ?? { action: 'cancel' });
      // The call's own time, which stops while the person answers a question of a server that holds the call open.
      const limit = new AbortController();
      const over = new AbortController();
      let timer: NodeJS.Timeout | undefined;
      const start = () => {
        timer = setTimeout(() => limit.abort(new Error('The call timed out')), MCP_TIMEOUT_MS);
      };
      const asked = (questions: (ServerQuestion | null)[]) =>
        questions.includes(null)
          ? failed(
              `${who} asked the person something that Yana cannot show, so the call did not finish. Tell the person.`,
              `${shown} asked something Yana can’t show`,
            )
          : null;
      let answer: { text: string; failed: boolean };
      let pluginView: string | undefined;
      let started = false;
      const unconfirmed = (reason: string): ToolOutcome => ({
        output: { error: `${reason} ${CHECK_WRITE}`, ...(person && { person }) },
        status: 'failed',
        plugin: { ...plugin(args), uncertain: identity(account.id, args) },
        ...toolLine('toolLines.pluginUncertain', { name: shown }),
      });
      // A returned error may explain a refusal or a partial change. Give the model the details
      // without treating the answer as a lost response or assuming that nothing happened.
      const reported = (reason: string): ToolOutcome => ({
        output: {
          error: `${reason}\nRetry only if you can establish that nothing changed and the cause is resolved. ${VERIFY_WRITE}`,
          ...(person && { person }),
        },
        status: 'failed',
        plugin: plugin(args),
        ...toolLine('toolLines.pluginError', { name: shown }),
      });
      try {
        const client = await connection(opened, server, who, signal);
        running.set(opened, async (params, asking) => {
          const question = questionOf(params, who, options.allowLoopback);
          if (!question || !options.held || !callId) return { action: 'cancel' };
          clearTimeout(timer);
          try {
            const reply = await options.held(
              { ...question, held: true },
              {
                tool: choice.name,
                callId,
                // The card goes when the server no longer asks, or its call has ended.
                signal: AbortSignal.any([signal, asking, over.signal]),
              },
            );
            said(question, reply);
            return answerFor(question, reply) as ElicitResult;
          } finally {
            if (!over.signal.aborted) start();
          }
        });
        start();
        started = !signal.aborted;
        const result = await client.callTool(
          {
            name: choice.tool,
            arguments: args,
            ...(given &&
              !given.asks.again && {
                inputResponses: Object.fromEntries(
                  given.asks.requests.map(({ key: each, question }) => [
                    each,
                    answerFor(question, given.answers[each] ?? { action: 'cancel' }),
                  ]),
                ),
                ...(given.asks.state !== undefined && { requestState: given.asks.state }),
              }),
          } as Parameters<Client['callTool']>[0],
          {
            // The time that counts is `limit`; the SDK's own only has to be longer than a held question.
            timeout: HELD_CALL_MS,
            signal: AbortSignal.any([signal, limit.signal]),
            ...(options.held && { allowInputRequired: true }),
          },
        );
        if (isInputRequiredResult(result)) {
          const requests = Object.entries(result.inputRequests ?? {}).map(([each, request]) => ({
            key: each,
            question:
              request.method === 'elicitation/create' ? questionOf(request.params, who, options.allowLoopback) : null,
          }));
          const refused = asked(requests.map((each) => each.question));
          if (refused) return refused;
          return {
            output: { error: 'The server’s question was not answered.' },
            status: 'failed',
            summary: `${shown} asked a question`,
            asks: {
              requests: requests as ServerAsks['requests'],
              ...(result.requestState !== undefined && { state: result.requestState }),
            },
          };
        }
        answer = resultOf(result);
        // A view that cannot be had takes nothing from the call: its text is there.
        if (definition.view && options.keepView && !answer.failed)
          pluginView = await keptView(client, definition.view, account.id, args, result, signal).catch(() => undefined);
      } catch (error) {
        if (signal.aborted)
          return started && !choice.readOnly
            ? unconfirmed('The reply was stopped.')
            : failed('The reply was stopped, so this did not finish.', `Stopped: ${shown}`);
        // An older server that needs a page done first: the call is made again after it.
        if (error instanceof UrlElicitationRequiredError && options.held) {
          const requests = error.elicitations.map((each, n) => ({
            key: String(n),
            question: questionOf({ ...each, mode: 'url' }, who, options.allowLoopback),
          }));
          const refused = asked(requests.map((each) => each.question));
          if (refused) return refused;
          if (requests.length > 0)
            return {
              output: { error: 'The server’s page was not opened.' },
              status: 'failed',
              summary: `${shown} asked a question`,
              asks: { requests: requests as ServerAsks['requests'], again: true },
            };
        }
        // A malformed request cannot have run. Other protocol errors can come from the tool itself.
        if (error instanceof ProtocolError) {
          if (
            started &&
            !choice.readOnly &&
            ![
              ProtocolErrorCode.ParseError,
              ProtocolErrorCode.InvalidRequest,
              ProtocolErrorCode.MethodNotFound,
              ProtocolErrorCode.InvalidParams,
            ].includes(error.code)
          )
            return reported(`${who} reported an error: ${hidden(error.message, secrets).slice(0, 1_000)}`);
          return failed(
            `${choice.plugin} refused the call: ${hidden(error.message, secrets).slice(0, 1_000)}`,
            `${shown} refused the call`,
          );
        }
        // A connection that failed is closed, and made again by the next call.
        const broken = connections.get(opened);
        connections.delete(opened);
        const client = await broken?.catch(() => undefined);
        void client?.close().catch(() => {});
        const problem = server.program
          ? programProblem(error, who, endedOf(client), secrets)
          : problemOf(error, server.address, Boolean(server.access.auth || server.access.managed));
        const message = server.program ? problem.message : hidden(problem.message, secrets).replace(/^\S+/, who);
        await options
          .noted(choice.pluginId, message, undefined, { id: account.id, badKey: problem.badKey })
          .catch(() => {});
        if (
          started &&
          !choice.readOnly &&
          !['signIn', 'refused', 'address'].includes(problem.kind) &&
          !(error instanceof SignInRenewed || (error instanceof Error && error.cause instanceof SignInRenewed))
        ) {
          // A client error such as a rate limit is a reply. A gateway failure can hide a completed write.
          const status = (error as { status?: number } | null)?.status;
          if (status && status >= 400 && status < 500) return reported(message);
          return unconfirmed(message);
        }
        return failed(
          problem.kind === 'signIn' ? `${message} Tell the person.` : `${message} Tell the person; it may work later.`,
          `Couldn’t use ${shown}`,
        );
      } finally {
        over.abort();
        clearTimeout(timer);
        running.delete(opened);
        // Managed credentials and permissions are scoped to this operation. Keep the
        // client through any held question and release it before the next invocation.
        if (managed) {
          const client = connections.get(opened);
          connections.delete(opened);
          await client?.then((open) => open.close()).catch(() => {});
        }
      }
      await options.noted(choice.pluginId, null, several ? who : undefined, { id: account.id }).catch(() => {});
      const text = cutOutput(hidden(answer.text, secrets), Math.max(1_000, options.maxChars()));
      options.used(text);
      if (answer.failed && !choice.readOnly) return reported(text);
      return answer.failed
        ? {
            output: { error: text, ...(person && { person }) },
            status: 'failed',
            summary: `${shown} answered with an error`,
          }
        : {
            output: { result: text, ...(person && { person }) },
            status: 'done',
            summary: `Used ${shown}`,
            plugin: plugin(args),
            ...(pluginView && { pluginView }),
          };
    };
    const keptView = async (
      client: Client,
      uri: string,
      accountId: string | null,
      args: Record<string, unknown>,
      { content, structuredContent, _meta }: Record<string, unknown>,
      signal: AbortSignal,
    ) => {
      const data = hiddenIn({ input: args, result: { content, structuredContent, _meta } }, (text) =>
        hidden(text, secrets),
      ) as Pick<KeptView, 'input' | 'result'>;
      const page = fitsView(data) ? await readView(client, uri, signal) : null;
      return page
        ? options.keepView?.({ pluginId: choice.pluginId, accountId, tool: choice.tool, page, ...data })
        : undefined;
    };
  }
  const offered =
    options.choices.length > SERVER_TOOLS_PER_REPLY ? finders(options.choices, tools, options.maxChars) : tools;
  if (offered[USE_TOOL]) offered[USE_TOOL].completed = completed;
  return {
    tools: offered,
    own: tools,
    close: async () => {
      const open = [...connections.values()];
      connections.clear();
      await Promise.all(open.map((each) => each.then((client) => client.close()).catch(() => {})));
    },
  };
}

// The words of a text, for finding tools: lowercase, split at anything but letters and digits and where a capital
// follows a small letter (so `add_note` and `addNote` give "add" and "note").
const wordsOf = (text: string) =>
  text
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1);

// Whether two words are the same but for their ending, as "page" and "pages".
const alike = (a: string, b: string) => Math.min(a.length, b.length) > 2 && (a.startsWith(b) || b.startsWith(a));
const matches = (words: Set<string>, word: string) =>
  words.has(word) ? 2 : [...words].some((each) => alike(each, word)) ? 1 : 0;

// The two tools that stand for many: FIND_TOOL ranks the reply's server tools by the words of a query (in the name
// first, then the description) and gives each one's name and input; USE_TOOL calls one by that name, with the same
// card, rules and checks as the tool itself.
function finders(
  choices: ServerChoice[],
  tools: Record<string, RunTool>,
  maxChars: () => number,
): Record<string, RunTool> {
  const servers = new Map<string, number>();
  for (const choice of choices) servers.set(choice.plugin, (servers.get(choice.plugin) ?? 0) + 1);
  const listed = [...servers].map(([plugin, count]) => `${plugin} (${count} tool${count === 1 ? '' : 's'})`).join(', ');
  const shape = (tool: RunTool) => {
    try {
      return z.toJSONSchema(tool.input, { io: 'input', unrepresentable: 'any' });
    } catch {
      return {};
    }
  };
  // A call of USE_TOOL as the tool's own: the tool, and its arguments as that tool reads them (or why not).
  const target = (raw: unknown) => {
    const { name, arguments: args } = (raw ?? {}) as { name?: unknown; arguments?: unknown };
    const choice = choices.find((each) => each.name === name);
    const tool = choice && tools[choice.name];
    if (!choice || !tool) return { error: `There is no tool named "${String(name)}". Find it with ${FIND_TOOL}.` };
    const parsed = tool.input.safeParse(args ?? {});
    if (!parsed.success)
      return {
        choice,
        tool,
        error: `The arguments do not fit ${choice.name}: ${parsed.error.issues
          .slice(0, 5)
          .map((issue) => `${issue.path.join('.') || 'arguments'}: ${issue.message}`)
          .join('; ')}. Its input is in what ${FIND_TOOL} gave.`,
      };
    return { choice, tool, args: parsed.data };
  };
  return {
    [FIND_TOOL]: {
      description: `Finds tools of your servers: ${listed}. Give words of what you need; it gives up to ${FOUND_PER_SEARCH} tools with their names and input. Then call one with ${USE_TOOL}.`,
      input: z.object({
        query: z.string().describe('Words of what the tool should do, as "create page" or "send email".'),
        server: z.string().optional().describe('Only the tools of this server, by its name.'),
      }),
      pending: 'Finding tools…',
      run: async (raw) => {
        const { query, server } = raw as { query: string; server?: string };
        const words = wordsOf(query);
        const only = server?.trim().toLowerCase();
        // By the server's name or the start of its tools' names; a name that fits none searches them all.
        const named = choices.filter((choice) =>
          [choice.plugin.toLowerCase(), choice.name.split('__')[0]].includes(only ?? ''),
        );
        const searched = named.length > 0 ? named : choices;
        const ranked = searched
          .map((choice, order) => {
            const tool = tools[choice.name];
            const name = new Set(wordsOf(choice.tool));
            const about = new Set(wordsOf(tool?.description ?? ''));
            const score = words.reduce((sum, word) => sum + 3 * matches(name, word) + matches(about, word), 0);
            return { choice, tool, score, order };
          })
          .filter((each) => each.score > 0 && each.tool)
          .sort((a, b) => b.score - a.score || a.order - b.order)
          .slice(0, FOUND_PER_SEARCH);
        const room = Math.max(4_000, maxChars());
        // Nothing matched (or a language whose words are not split): the names, to search again with.
        if (ranked.length === 0) {
          const names = searched.map((choice) => choice.name);
          while (names.length > 1 && JSON.stringify(names).length > room) names.pop();
          return {
            output: {
              tools: [],
              names,
              note: `No tool matched. These are the names${names.length < searched.length ? ' of the first ones' : ''}: search again with words of a name to get its input.`,
            },
            status: 'done',
            summary: 'Found no tools',
          };
        }
        const found = ranked.map(({ choice, tool }) => ({
          name: choice.name,
          server: choice.plugin,
          description: (tool as RunTool).description.slice(0, 1_000),
          input: shape(tool as RunTool) as Record<string, unknown>,
        }));
        let text = JSON.stringify(found);
        // Within the room of a tool's answer: the last ones go first.
        while (found.length > 1 && text.length > room) {
          found.pop();
          text = JSON.stringify(found);
        }
        const [first] = found;
        if (first && text.length > room) first.input = { note: 'Too long to show. Call it with what you know.' };
        return {
          output: { tools: found },
          status: 'done',
          summary: `Found ${found.length} tool${found.length === 1 ? '' : 's'}`,
        };
      },
    },
    [USE_TOOL]: {
      description: `Calls a tool of your servers by its name from ${FIND_TOOL}, with its arguments.`,
      input: z.object({
        name: z.string().describe(`The tool's name, as ${FIND_TOOL} gave it.`),
        // Some models write them as JSON in a string, or as null.
        arguments: z
          .preprocess((value) => {
            if (value === null) return {};
            if (typeof value !== 'string') return value;
            try {
              return JSON.parse(value);
            } catch {
              return value;
            }
          }, z.record(z.string(), z.unknown()).optional())
          .describe('The tool’s arguments, as its input says.'),
      }),
      pending: (raw) => {
        const found = target(raw);
        return (found.tool && pendingLine(found.tool, found.args ?? {})) || 'Using a server tool…';
      },
      plugin: (raw) => {
        const { tool, args } = target(raw);
        return tool?.plugin?.(args ?? {});
      },
      beforeApproval: async (raw, callId, step) => {
        const found = target(raw);
        return found.tool && 'args' in found
          ? ((await found.tool.beforeApproval?.(found.args, callId, step)) ?? null)
          : null;
      },
      approval: (raw, call) => {
        const found = target(raw);
        if (!found.tool || !('args' in found)) return null;
        const ask = found.tool.approval?.(found.args, call) ?? null;
        return ask && { ...ask, as: found.choice.name };
      },
      run: async (raw, context) => {
        const found = target(raw);
        if (!found.tool || !('args' in found))
          return failed(
            found.error ?? 'No such tool.',
            found.choice
              ? `${found.choice.tool} of ${found.choice.plugin}: wrong input`
              : `${String((raw as { name?: unknown })?.name ?? 'A tool')} not found`,
          );
        return found.tool.run(found.args, context);
      },
      resume: async (raw, asks, answers, context) => {
        const found = target(raw);
        if (!found.tool?.resume || !('args' in found)) return failed('No such tool.', 'A tool not found');
        return found.tool.resume(found.args, asks, answers, context);
      },
    },
  };
}
