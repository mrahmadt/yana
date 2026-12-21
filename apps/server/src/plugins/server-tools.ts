import { SERVER_TOOLS_PER_REPLY, type ToolRule } from '@app/contracts';
import { type Client, ProtocolError } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { cutOutput } from '../chat/computer-tools';
import type { RunTool, ToolOutcome } from '../chat/tools';
import { connect, type Headers, MCP_TIMEOUT_MS, offeredName, problemOf, resultOf } from './mcp';

// A server tool as a reply offers it, saved with the reply's choices so that a recovered reply offers the same tools
// and asks for the same calls: its rule is the one when the reply began (none in replies from before rules: Ask).
export type ServerChoice = {
  name: string;
  toolId: string;
  pluginId: string;
  plugin: string;
  tool: string;
  hash: string;
  rule?: ToolRule;
  readOnly?: boolean;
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
    rule: ToolRule;
    readOnly: boolean;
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
      rule: row.rule,
      readOnly: row.readOnly,
    });
  }
  return chosen;
}

const failed = (error: string, summary: string): ToolOutcome => ({ output: { error }, status: 'failed', summary });

// A short view of a call's input for the card.
const shownInput = (input: unknown) => {
  const text = JSON.stringify(input ?? {});
  return text.length > 2_000 ? `${text.slice(0, 2_000)}…` : text;
};

// The reply's tools for its chosen server tools. `definitions`: the saved description and schema of each tool by its
// id (a tool removed since the reply began has none: it is still offered, so the list stays the same, and its call
// says it is gone). `server`: the address and headers, only while the plugin is the person's and the assistant's.
// A call asks the person first, unless its tool is allowed (by its rule, or "Always allow" earlier in the reply) and
// either says it only reads or comes before any outside material: after that, an allowed tool asks again.
// Connections are made when a call first needs one and closed after the reply.
export function serverRunTools(options: {
  choices: ServerChoice[];
  definitions: Map<string, { description: string; schema: Record<string, unknown>; hash?: string }>;
  server: (pluginId: string) => Promise<{ address: string; headers: Headers } | null>;
  noted: (pluginId: string, error: string | null) => Promise<void>;
  allowLoopback: boolean;
  maxChars: () => number;
  used: (text: string) => void;
}): { tools: Record<string, RunTool>; close: () => Promise<void> } {
  const connections = new Map<string, Promise<Client>>();
  const connection = (pluginId: string, address: string, headers: Headers, signal: AbortSignal) => {
    let open = connections.get(pluginId);
    if (!open) {
      open = connect(address, headers, options.allowLoopback, signal);
      connections.set(pluginId, open);
      open.catch(() => connections.delete(pluginId));
    }
    return open;
  };
  const tools: Record<string, RunTool> = {};
  for (const choice of options.choices) {
    // A definition accepted since the reply began is not the one it offered: the tool counts as gone.
    const saved = options.definitions.get(choice.toolId);
    const definition = saved && (!saved.hash || saved.hash === choice.hash) ? saved : undefined;
    let input: z.ZodType = z.object({});
    try {
      if (definition) input = z.fromJSONSchema(definition.schema as never);
    } catch {}
    const label = `${choice.tool} of ${choice.plugin}`;
    tools[choice.name] = {
      description: `${choice.plugin}: ${definition?.description || choice.tool}`,
      input,
      pending: `Using ${label}…`,
      approval: (raw, call) => {
        const allowed = choice.rule === 'allow' || call?.always === true;
        if (allowed && (choice.readOnly || call?.outside === false)) return null;
        return {
          action: `use ${label}`,
          detail: shownInput(raw),
          pluginToolId: choice.toolId,
          ...(allowed && { again: true as const }),
        };
      },
      run: async (raw, { signal }) => {
        if (!definition)
          return failed(`${label} was removed from your tools. Go on without it.`, `${label} is no longer available`);
        const server = await options.server(choice.pluginId);
        if (!server)
          return failed(
            `${choice.plugin} was removed, or it is no longer given to you. Go on without it.`,
            `${choice.plugin} is no longer available`,
          );
        let answer: { text: string; failed: boolean };
        try {
          const client = await connection(choice.pluginId, server.address, server.headers, signal);
          answer = resultOf(
            await client.callTool(
              { name: choice.tool, arguments: (raw ?? {}) as Record<string, unknown> },
              { timeout: MCP_TIMEOUT_MS, signal },
            ),
          );
        } catch (error) {
          if (signal.aborted) return failed('The reply was stopped, so this did not finish.', `Stopped: ${label}`);
          // The server refused this call (as for wrong arguments): its reason goes to the model, and the connection stays.
          if (error instanceof ProtocolError)
            return failed(
              `${choice.plugin} refused the call: ${error.message.slice(0, 1_000)}`,
              `${label} refused the call`,
            );
          // A connection that failed is closed, and made again by the next call.
          const broken = connections.get(choice.pluginId);
          connections.delete(choice.pluginId);
          void broken?.then((client) => client.close()).catch(() => {});
          const problem = problemOf(error, server.address);
          await options.noted(choice.pluginId, problem.message).catch(() => {});
          return failed(
            `${problem.message.replace(/^\S+/, choice.plugin)} Tell the person; it may work later.`,
            `Couldn’t use ${label}`,
          );
        }
        await options.noted(choice.pluginId, null).catch(() => {});
        const text = cutOutput(answer.text, Math.max(1_000, options.maxChars()));
        options.used(text);
        return answer.failed
          ? { output: { error: text }, status: 'failed', summary: `${label} answered with an error` }
          : { output: { result: text }, status: 'done', summary: `Used ${label}` };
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
