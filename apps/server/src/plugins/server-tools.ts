import { SERVER_TOOLS_PER_REPLY, type ToolRule } from '@app/contracts';
import { type Client, ProtocolError } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { cutOutput } from '../chat/computer-tools';
import type { RunTool, ToolOutcome } from '../chat/tools';
import { type Access, connect, MCP_TIMEOUT_MS, offeredName, problemOf, resultOf } from './mcp';

// An account a reply may use a tool on, with the tool's rule there when the reply began.
export type ChoiceAccount = { id: string; label: string; rule: ToolRule };

// A server tool as a reply offers it, saved with the reply's choices so that a recovered reply offers the same tools
// and asks for the same calls: the accounts it may use and its rules on them are the ones when the reply began.
// Replies from before accounts saved one `rule` and no accounts: they use the server's oldest account.
export type ServerChoice = {
  name: string;
  toolId: string;
  pluginId: string;
  plugin: string;
  tool: string;
  hash: string;
  rule?: ToolRule;
  readOnly?: boolean;
  accounts?: ChoiceAccount[];
  // The server has two accounts or more: a call names one, also when the tool is blocked on all but one.
  several?: boolean;
};

// The tools a reply offers, from the assistant's usable server tools (by slug, then name): at most
// SERVER_TOOLS_PER_REPLY, each under a name unique in the reply.
export function chooseServerTools(
  rows: {
    id: string;
    pluginId: string;
    plugin: string;
    slug: string;
    name: string;
    hash: string;
    readOnly: boolean;
    accounts: ChoiceAccount[];
    several: boolean;
  }[],
): ServerChoice[] {
  const chosen: ServerChoice[] = [];
  for (const row of rows) {
    if (chosen.length >= SERVER_TOOLS_PER_REPLY) break;
    let name = offeredName(row.slug, row.name);
    for (let n = 2; chosen.some((each) => each.name === name); n++)
      name = `${offeredName(row.slug, row.name).slice(0, 60)}_${n}`;
    chosen.push({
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
function withAccount(schema: Record<string, unknown>, key: string, labels: string[]): Record<string, unknown> {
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

// A short view of a call's input for the card.
const shownInput = (input: unknown) => {
  const text = JSON.stringify(input ?? {});
  return text.length > 2_000 ? `${text.slice(0, 2_000)}…` : text;
};

// The reply's tools for its chosen server tools. `definitions`: the saved description and schema of each tool by its
// id (a tool removed since the reply began has none: it is still offered, so the list stays the same, and its call
// says it is gone). `account`: the address and key of an account, only while the plugin is the person's and the
// assistant's; with no account id, the server's oldest. With two or more accounts, a call names one by its label.
// A call asks the person first, unless its tool is allowed on that account (by its rule, or "Always allow" earlier in
// the reply) and either says it only reads or comes before any outside material: after that, an allowed tool asks
// again. Connections are made per account when a call first needs one, and closed after the reply.
export function serverRunTools(options: {
  choices: ServerChoice[];
  definitions: Map<string, { description: string; schema: Record<string, unknown>; hash?: string }>;
  account: (pluginId: string, accountId: string | null) => Promise<{ address: string; access: Access } | null>;
  noted: (pluginId: string, error: string | null, of?: string) => Promise<void>;
  allowLoopback: boolean;
  maxChars: () => number;
  used: (text: string) => void;
}): { tools: Record<string, RunTool>; close: () => Promise<void> } {
  const connections = new Map<string, Promise<Client>>();
  const connection = (key: string, address: string, access: Access, signal: AbortSignal) => {
    let open = connections.get(key);
    if (!open) {
      open = connect(address, access, options.allowLoopback, signal);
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
    const accounts: (ChoiceAccount | { id: null; label: string; rule: ToolRule })[] = choice.accounts ?? [
      { id: null, label: '', rule: choice.rule ?? 'ask' },
    ];
    const several = accounts.length > 1 || choice.several === true;
    const key = accountArgument(definition?.schema);
    const labels = accounts.map((account) => account.label);
    let input: z.ZodType = z.object({});
    try {
      if (definition)
        input = z.fromJSONSchema((several ? withAccount(definition.schema, key, labels) : definition.schema) as never);
    } catch {}
    // The account a call names (the only one, with one), and the call's own arguments.
    const which = (raw: unknown) => {
      const args = { ...((raw ?? {}) as Record<string, unknown>) };
      if (!several) return { account: accounts[0], args };
      const label = args[key];
      delete args[key];
      return { account: accounts.find((account) => account.label === label), args };
    };
    const label = `${choice.tool} of ${choice.plugin}`;
    const description = `${choice.plugin}: ${definition?.description || choice.tool}`;
    tools[choice.name] = {
      description: several
        ? `${description}\nAccounts: ${labels.join(', ')}. Name the one to use in "${key}"; there is no default.`
        : description,
      input,
      pending: `Using ${label}…`,
      approval: (raw, call) => {
        const { account, args } = which(raw);
        if (!account || !definition) return null;
        const allowed = account.rule === 'allow' || call?.always.has(`${choice.name}:${account.id ?? ''}`) === true;
        if (allowed && (choice.readOnly || call?.outside === false)) return null;
        return {
          action: several ? `use ${label} (${account.label})` : `use ${label}`,
          detail: shownInput(args),
          pluginToolId: choice.toolId,
          ...(account.id && { pluginAccountId: account.id }),
          ...(allowed && { again: true as const }),
        };
      },
      run: async (raw, { signal }) => {
        if (!definition)
          return failed(`${label} was removed from your tools. Go on without it.`, `${label} is no longer available`);
        const { account, args } = which(raw);
        if (!account)
          return failed(
            `Name one of these accounts of ${choice.plugin} in "${key}": ${labels.join(', ')}.`,
            `${label}: no such account`,
          );
        const shown = several ? `${label} (${account.label})` : label;
        const server = await options.account(choice.pluginId, account.id);
        if (!server)
          return failed(
            `${several ? `The account ${account.label} of ${choice.plugin}` : choice.plugin} was removed, or it is no longer given to you. Go on without it.`,
            `${shown} is no longer available`,
          );
        const opened = account.id ?? choice.pluginId;
        let answer: { text: string; failed: boolean };
        try {
          const client = await connection(opened, server.address, server.access, signal);
          answer = resultOf(
            await client.callTool({ name: choice.tool, arguments: args }, { timeout: MCP_TIMEOUT_MS, signal }),
          );
        } catch (error) {
          if (signal.aborted) return failed('The reply was stopped, so this did not finish.', `Stopped: ${shown}`);
          // The server refused this call (as for wrong arguments): its reason goes to the model, and the connection stays.
          if (error instanceof ProtocolError)
            return failed(
              `${choice.plugin} refused the call: ${error.message.slice(0, 1_000)}`,
              `${shown} refused the call`,
            );
          // A connection that failed is closed, and made again by the next call.
          const broken = connections.get(opened);
          connections.delete(opened);
          void broken?.then((client) => client.close()).catch(() => {});
          const problem = problemOf(error, server.address, Boolean(server.access.auth));
          const message = problem.message.replace(
            /^\S+/,
            several ? `${choice.plugin} (${account.label})` : choice.plugin,
          );
          await options.noted(choice.pluginId, message).catch(() => {});
          return failed(
            problem.kind === 'signIn'
              ? `${message} Tell the person.`
              : `${message} Tell the person; it may work later.`,
            `Couldn’t use ${shown}`,
          );
        }
        await options
          .noted(choice.pluginId, null, several ? `${choice.plugin} (${account.label})` : undefined)
          .catch(() => {});
        const text = cutOutput(answer.text, Math.max(1_000, options.maxChars()));
        options.used(text);
        return answer.failed
          ? { output: { error: text }, status: 'failed', summary: `${shown} answered with an error` }
          : { output: { result: text }, status: 'done', summary: `Used ${shown}` };
      },
    };
  }
  return {
    tools,
    close: async () => {
      const open = [...connections.values()];
      connections.clear();
      await Promise.all(open.map((each) => each.then((client) => client.close()).catch(() => {})));
    },
  };
}
