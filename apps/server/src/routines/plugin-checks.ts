import type { PluginCheck } from '@app/contracts';
import { untranslated } from '@app/text';
import { type Client, isInputRequiredResult, ProtocolError } from '@modelcontextprotocol/client';
import { Inject, Injectable } from '@nestjs/common';
import type { Config } from '../config';
import { BadRequestException } from '../errors';
import { looksLikeSecret } from '../memory/secret-like';
import { connect, MCP_TIMEOUT_MS, problemOf } from '../plugins/mcp';
import { PluginsService } from '../plugins/plugins.service';
import { endedOf, programProblem } from '../plugins/program';
import { ProgramsService } from '../plugins/programs.service';
import { accountArgument, chooseServerTools } from '../plugins/server-tools';
import { CONFIG } from '../tokens';
import { hidden } from '../vault/tools';
import { CheckProblem, itemsOf } from './plugin-check';

type Owner = { userId: string; assistantId: string };

// Calls the tool of a plugin that a routine checks, as the routine's owner and with the assistant's plugins. The person
// agreed to this tool with these arguments when they saved the routine, so a check asks nobody.
@Injectable()
export class PluginChecks {
  constructor(
    @Inject(PluginsService) private readonly plugins: PluginsService,
    @Inject(ProgramsService) private readonly programs: ProgramsService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  // The check that the assistant names, by the tool's name in its reply.
  async resolve({ assistantId }: Owner, name: string, input: Record<string, unknown>) {
    const refused = (text: string) => new BadRequestException(untranslated(text));
    const choice = chooseServerTools(await this.plugins.serverTools(assistantId)).find((each) => each.name === name);
    if (!choice) throw refused(`There is no plugin tool named "${name}".`);
    if (!choice.readOnly)
      throw refused(
        `${choice.tool} does not say that it only reads, so Yana cannot use it by itself. Choose a tool that only reads, or a schedule.`,
      );
    if (looksLikeSecret(JSON.stringify(input).replace(/["{},]+/g, ' ')))
      throw refused('Keep passwords and codes out of the arguments.');
    const rest = { ...input };
    let account = choice.accounts?.[0];
    if (choice.several) {
      const definition = (await this.plugins.toolDefinitions([choice.toolId])).get(choice.toolId);
      const key = accountArgument(definition?.schema);
      account = choice.accounts?.find((each) => each.label === rest[key]);
      delete rest[key];
      if (!account)
        throw refused(`Name the account in "${key}": ${choice.accounts?.map((each) => each.label).join(', ')}.`);
    }
    if (!account) throw refused(`${choice.plugin} has no account.`);
    const { pluginId, plugin, tool, hash } = choice;
    return {
      pluginId,
      plugin,
      accountId: account.id,
      account: choice.several ? account.label : null,
      tool,
      hash,
      input: rest,
    };
  }

  // The items that the tool gives now. `known`: an earlier check read a list from it.
  async items({ userId, assistantId }: Owner, check: Omit<PluginCheck, 'every'>, known: boolean, signal?: AbortSignal) {
    const { pluginId, accountId, tool, plugin } = check;
    // As the person accepted it, still only reading, and not blocked since.
    const same = (await this.plugins.serverTools(assistantId)).some(
      (each) =>
        each.pluginId === pluginId &&
        each.name === tool &&
        each.hash === check.hash &&
        each.readOnly &&
        each.accounts.some((account) => account.id === accountId),
    );
    const server = same && (await this.plugins.accountFor(userId, assistantId, pluginId, accountId));
    if (!server) throw new CheckProblem('tool_gone', untranslated(`${tool} of ${plugin} is no longer available.`));
    const secrets = await this.plugins.serverSecrets(assistantId);
    const who = check.account ? `${plugin} (${check.account})` : plugin;
    const { address, access, program } = server;
    let client: Client | undefined;
    try {
      client = program
        ? await this.programs.connect(assistantId, program, access.headers, who, { signal })
        : await connect(address, access, this.config.WEB_ALLOW_LOOPBACK === true, signal);
      const result = await client.callTool({ name: tool, arguments: check.input }, { timeout: MCP_TIMEOUT_MS, signal });
      if (isInputRequiredResult(result))
        throw new CheckProblem(
          'tool_unreadable',
          untranslated(`${who} asks the person a question, so Yana cannot check it by itself.`),
        );
      await this.plugins.noteServer(pluginId, null, check.account ? who : undefined).catch(() => {});
      const items = itemsOf(result, known);
      // A plugin's own keys never reach the model.
      return secrets.length ? (JSON.parse(hidden(JSON.stringify(items), secrets)) as unknown[]) : items;
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof CheckProblem)
        throw new CheckProblem(error.reason, untranslated(hidden(error.message, secrets)));
      if (error instanceof ProtocolError)
        throw new CheckProblem(
          'tool_unreadable',
          untranslated(`${who} refused the call: ${hidden(error.message, secrets).slice(0, 1_000)}`),
        );
      const problem = program
        ? programProblem(error, who, endedOf(client), secrets)
        : problemOf(error, address, Boolean(access.auth));
      const message = program ? problem.message : hidden(problem.message, secrets).replace(/^\S+/, who);
      await this.plugins.noteServer(pluginId, message).catch(() => {});
      throw new CheckProblem(
        problem.kind === 'signIn' || problem.kind === 'refused' ? 'tool_sign_in' : 'tool_down',
        untranslated(message),
      );
    } finally {
      await client?.close().catch(() => {});
    }
  }
}
