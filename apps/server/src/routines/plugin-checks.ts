import { isDeepStrictEqual } from 'node:util';
import type { PluginEventCheck, PluginListCheck } from '@app/contracts';
import { untranslated } from '@app/text';
import { type Client, isInputRequiredResult, ProtocolError } from '@modelcontextprotocol/client';
import { EventsError } from '@modelcontextprotocol/client/ext/events';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { changedKey } from '../chat/plugin-release';
import { hiddenIn } from '../chat/tools';
import type { Config } from '../config';
import type { Db } from '../db';
import { BadRequestException } from '../errors';
import { looksLikeSecret } from '../memory/secret-like';
import { AccountNotices } from '../plugins/account-notices';
import { type CommitEvents, eventHash, ReplayUnavailable } from '../plugins/events';
import { connect, INPUT_MAX, MCP_TIMEOUT_MS, problemOf, ServerProblem } from '../plugins/mcp';
import { PluginsService } from '../plugins/plugins.service';
import { endedOf, programProblem } from '../plugins/program';
import { ProgramsService } from '../plugins/programs.service';
import { accountArgument, chooseServerTools, type ServerChoice } from '../plugins/server-tools';
import { CONFIG } from '../tokens';
import { hidden } from '../vault/tools';
import { CheckProblem, itemsOf } from './plugin-check';

type Owner = { userId: string; assistantId: string; groupId?: string | null };

// Calls the tool of a plugin that a routine checks, as the routine's owner and with the assistant's plugins. The person
// agreed to this tool with these arguments when they saved the routine, so a check asks nobody.
@Injectable()
export class PluginChecks {
  constructor(
    @Inject(PluginsService) private readonly plugins: PluginsService,
    @Inject(AccountNotices) private readonly accountNotices: AccountNotices,
    @Inject(ProgramsService) private readonly programs: ProgramsService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async events(owner: Owner, accountId?: string, signal?: AbortSignal) {
    const accounts = await this.plugins.eventAccounts(owner.userId, owner.assistantId, accountId);
    if (!accountId) return { accounts };
    const account = accounts[0];
    if (!account) throw new BadRequestException(untranslated('Choose an assigned plugin account.'));
    const events = await this.plugins.eventsFor(owner.userId, owner.assistantId, account.pluginId, accountId, signal);
    return { accounts, events: events ?? [] };
  }

  async event(
    owner: Owner,
    accountId: string,
    name: string,
    input: Record<string, unknown>,
    every: number,
    signal: AbortSignal,
    delivery: PluginEventCheck['delivery'] = 'poll',
  ): Promise<PluginEventCheck> {
    const { accounts, events } = await this.events(owner, accountId, signal);
    const account = accounts[0];
    const matches = events?.filter((e) => e.name === name);
    const event = matches?.[0];
    if (!account || !event || matches?.length !== 1 || !event.delivery.includes(delivery))
      throw new BadRequestException(untranslated('Choose a delivery mode offered for this event.'));
    if (Buffer.byteLength(JSON.stringify(input)) > INPUT_MAX)
      throw new BadRequestException(untranslated('The event filters are too long.'));
    if (looksLikeSecret(JSON.stringify(input).replace(/["{},]+/g, ' ')))
      throw new BadRequestException(untranslated('Keep passwords and codes out of the arguments.'));
    try {
      z.fromJSONSchema(event.inputSchema as never).parse(input);
    } catch {
      throw new BadRequestException(untranslated('Check the filters against the event input schema.'));
    }
    return {
      ...account,
      account: account.account || null,
      delivery,
      event: name,
      hash: eventHash(event),
      input,
      every,
    };
  }

  // The check that the assistant names: `choice` is that tool of its reply, the one that its approval was about.
  async resolve(choice: ServerChoice | undefined, name: string, input: Record<string, unknown>) {
    const refused = (text: string) => new BadRequestException(untranslated(text));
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
    if (account.onceOnly) throw refused('This tool needs approval for each call. Choose another tool.');
    const { pluginId, plugin, tool, hash } = choice;
    return {
      pluginId,
      plugin,
      accountId: account.id,
      account: choice.several ? account.label : null,
      tool,
      hash,
      ...((account.release ?? choice.release) && { release: account.release ?? choice.release }),
      input: rest,
    };
  }

  private async cleanPage(owner: Owner, page: Parameters<CommitEvents>[0]) {
    const secrets = page.events.length ? await this.plugins.serverSecrets(owner.assistantId) : [];
    return {
      ...page,
      events: page.events.map((e) => ({ ...e, data: hiddenIn(e.data, (text) => hidden(text, secrets)) })),
    };
  }

  async poll(
    owner: Owner,
    check: PluginEventCheck,
    cursor: string | null,
    signal?: AbortSignal,
    commit?: (page: Awaited<ReturnType<PluginChecks['cleanPage']>>) => Promise<boolean>,
  ) {
    const { pluginId, accountId, event: name, hash, input } = check;
    const gone = () => new CheckProblem('tool_gone', untranslated('The approved plugin event is unavailable.'));
    try {
      if (check.delivery === 'push') {
        if (cursor !== null && !commit) throw gone();
        const saved = await this.plugins.streamFor(
          owner.userId,
          owner.assistantId,
          pluginId,
          accountId,
          { name, hash, input },
          cursor,
          async (page) => (commit ? commit(await this.cleanPage(owner, page)) : false),
          signal,
        );
        if (saved === null) throw gone();
        return { cursor: saved, events: [], hasMore: false, truncated: false, nextPollMs: undefined };
      }
      const page = await this.plugins.pollFor(
        owner.userId,
        owner.assistantId,
        pluginId,
        accountId,
        { name, hash, input },
        cursor,
        signal,
      );
      if (!page) throw gone();
      return await this.cleanPage(owner, page);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof ReplayUnavailable) throw error;
      if (
        error instanceof EventsError &&
        ['invalidParams', 'notFound', 'forbidden', 'unsupported'].includes(error.kind)
      )
        throw gone();
      if (error instanceof ServerProblem && (error.kind === 'signIn' || error.kind === 'refused')) {
        const told = await this.accountNotices
          .noted(owner, pluginId, error.message, undefined, { id: accountId, badKey: error.badKey })
          .catch(() => false);
        throw new CheckProblem('tool_sign_in', untranslated('Sign in to the plugin again.'), told);
      }
      throw error;
    }
  }

  async listTarget(assistantId: string, check: Omit<PluginListCheck, 'every'>, db?: Pick<Db, 'select'>) {
    const { pluginId, accountId, tool } = check;
    // As the person accepted it, still only reading, and not blocked since.
    const same = (await this.plugins.serverTools(assistantId, db)).find(
      (each) => each.pluginId === pluginId && each.name === tool && each.hash === check.hash && each.readOnly,
    );
    const choice = same && chooseServerTools([same])[0];
    const offered = choice?.accounts?.find(
      (account) => account.id === accountId && !account.onceOnly && account.rule !== 'block',
    );
    return choice && offered
      ? { choice: offered.release ? { ...choice, release: offered.release } : choice, offered }
      : null;
  }

  // The items that the tool gives now. `known`: an earlier check read a list from it.
  async items(owner: Owner, check: Omit<PluginListCheck, 'every'>, known: boolean, signal?: AbortSignal) {
    const { userId, assistantId } = owner;
    const { pluginId, accountId, tool, plugin } = check;
    const target = await this.listTarget(assistantId, check);
    if (changedKey(check.release, target?.choice.release))
      throw new CheckProblem(
        'tool_identity',
        untranslated('The key changed. Ask the person to review and re-enable this routine.'),
      );
    const server =
      target &&
      isDeepStrictEqual(target.choice.release, check.release) &&
      (await this.plugins.accountFor(userId, assistantId, pluginId, accountId, target.choice, target.offered));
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
      await this.plugins.noteServer(pluginId, null, check.account ? who : undefined, { id: accountId }).catch(() => {});
      const found = itemsOf(result, known, check.parts);
      // A plugin's own keys never reach the model.
      return {
        ...found,
        items: found.items.map((item) => hiddenIn(item, (text) => hidden(text, secrets))),
        // A program runs on the assistant's computer, which each check wakes.
        program: !!program,
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof CheckProblem) throw error;
      if (error instanceof ProtocolError)
        throw new CheckProblem(
          'tool_unreadable',
          untranslated(`${who} refused the call. Compare the input with what the tool takes.`),
        );
      const problem = program
        ? programProblem(error, who, endedOf(client), secrets)
        : problemOf(error, address, Boolean(access.auth || access.managed));
      const message = program ? problem.message : hidden(problem.message, secrets).replace(/^\S+/, who);
      const told = await this.accountNotices
        .noted(owner, pluginId, message, undefined, { id: accountId, badKey: problem.badKey })
        .catch(() => false);
      // The details are for the person, on the plugin's page.
      throw problem.kind === 'signIn' || problem.kind === 'refused'
        ? new CheckProblem('tool_sign_in', untranslated(`${who} needs the person to sign in again in Plugins.`), told)
        : new CheckProblem('tool_down', untranslated(`${who} did not answer. Its page in Plugins says why.`));
    } finally {
      await client?.close().catch(() => {});
    }
  }
}
