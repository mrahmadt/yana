import { createHash } from 'node:crypto';
import {
  type ManagedPair,
  type OwnPluginInput,
  type PackageServer,
  PLUGINS_MAX,
  type PluginAccountGrants,
  type PluginProgram,
  type PluginToolRelease,
  type PluginView,
  type QuestionAnswer,
  type ToolRule,
} from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import { ComputersService } from '../computers/computers.service';
import type { Config } from '../config';
import type { Db } from '../db';
import {
  assistantPlugins,
  assistants,
  chats,
  assistantPluginAccounts as grants,
  managedPlugins,
  messages,
  pluginAccounts,
  pluginServers,
  pluginSkills,
  plugins,
  pluginToolRules,
  pluginTools,
  pluginViewPages,
  pluginViews,
  writerId,
} from '../db/schema';
import { ConflictException, ForbiddenException } from '../errors';
import { revokeEvents } from '../routines/plugin-events';
import type { SecretBox } from '../secret-box';
import { CONFIG, DB, SECRET_BOX } from '../tokens';
import { PluginCatalogService } from './catalog';
import { configurationFor } from './configuration';
import { configuredAccess } from './configured-access';
import { type CommitEvents, type EventSource, pollEvents, readEvents, streamEvents } from './events';
import { ManagedService, serving, servingPolicy } from './managed.service';
import { installationAccess, saveManagedKey } from './managed-credentials';
import { ManagedRevocations } from './managed-revocations';
import { type Access, type Headers, type ServerTool, slugFor } from './mcp';
import { secretsIn } from './programs.service';
import type { ChoiceAccount, KeptView, NotedAccount, Reached, ServerChoice } from './server-tools';
import { type SignedIn, SignInService } from './sign-in';
import type { SkillLine } from './skills';
import type { ViewPage } from './views';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Db | Tx;

// Keep the owner looking at the attached release even while it is paused.
function attached(
  row: Pick<typeof managedPlugins.$inferSelect, 'state' | 'image' | 'previousImage' | 'policy' | 'previousPolicy'>,
) {
  return row.state === 'running'
    ? { image: row.image, policy: row.policy }
    : {
        image: row.previousImage ?? row.image,
        policy: row.previousPolicy ?? row.policy,
      };
}

// Companion roles belong to the release whose skills are attached. During an
// upgrade the new roles cannot take effect before the replacement is ready.
const enabledSkill = sql`(${plugins.kind} <> 'server' or exists (
  select 1 from managed_plugins m where m.id = ${plugins.id} and m.owner = ${plugins.userId}
  and ((case when m.state='running' then m.policy else coalesce(m.previous_policy,m.policy) end)->'companion'->'skills'->>${pluginSkills.name} = 'required'
    or jsonb_exists(${assistantPlugins.managedSkills},${pluginSkills.name}))
))`;
const skillImage = sql<string | null>`(select case when m.state='running' then m.image
  when m.state in ('pending','failed','blocked') then m.previous_image end
  from managed_plugins m where m.id=${plugins.id} and m.desired='running')`;

function permission(owner: ToolRule | null | undefined, restriction?: 'ask' | 'block') {
  const rule: ToolRule = owner === 'block' ? 'block' : (restriction ?? owner ?? 'ask');
  return { rule, ...(restriction === 'ask' && { onceOnly: true as const }) };
}

type Origin = (typeof plugins.$inferSelect)['origin'];
type SkillRows = (OwnPluginInput['skills'][number] & { files?: Record<string, string> })[];

export type Clash = { skill: string; plugin: string };
export type PluginResult = { plugin: PluginView } | { error: 'full' } | { error: 'clash'; clash: Clash };
// A plugin as it was saved, or the refusal that the person reads.
export function savedPlugin(result: PluginResult): PluginView {
  if ('plugin' in result) return result.plugin;
  if (result.error === 'full') throw new ConflictException('plugins.full', { count: PLUGINS_MAX });
  throw new ConflictException('plugins.skillClash', result.clash);
}

export type AccountResult =
  | { plugin: PluginView }
  | { error: 'gone' | 'full' | 'firstLabel' | 'taken' | 'last' | 'signedIn' };

// The accounts a server may have.
const ACCOUNTS_MAX = 20;

// A person's plugins and the assistants that use them. Every call names the person, and reaches only their rows.
@Injectable()
export class PluginsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
    @Inject(SignInService) private readonly signIns: SignInService,
    @Inject(PluginCatalogService) private readonly catalog: PluginCatalogService,
    @Inject(ComputersService) private readonly computers: ComputersService,
    @Inject(ManagedRevocations) private readonly revocations: ManagedRevocations,
    @Inject(ManagedService) private readonly managed: ManagedService,
  ) {}

  saveManagedKey(owner: string, id: string, revision: number, credentialRevision: number, value: string | null) {
    return saveManagedKey(this.db, this.box, owner, id, revision, credentialRevision, value);
  }

  // Why the catalog blocks a plugin of a person: a package by its place on GitHub, a server by its address.
  private blocked(row: { kind: string; source: string }, server?: string | null): string | undefined {
    return this.catalog.blockedReason({
      ...(row.kind === 'github' && { source: row.source }),
      ...(server && { server }),
    });
  }

  // `id`: only that plugin.
  async list(userId: string, db: Reader = this.db, id?: string): Promise<PluginView[]> {
    const rows = await db
      .select()
      .from(plugins)
      .where(and(eq(plugins.userId, userId), id ? eq(plugins.id, id) : undefined))
      .orderBy(asc(plugins.createdAt));
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    // The names of the files only: their text stays in the database until a skill is loaded.
    const skills = await db
      .select({
        id: pluginSkills.id,
        pluginId: pluginSkills.pluginId,
        name: pluginSkills.name,
        description: pluginSkills.description,
        instructions: pluginSkills.instructions,
        lastUsedAt: pluginSkills.lastUsedAt,
        files: sql<
          string[]
        >`coalesce((select array_agg(k order by k) from jsonb_object_keys(${pluginSkills.files}) k), '{}')`,
      })
      .from(pluginSkills)
      .where(inArray(pluginSkills.pluginId, ids))
      .orderBy(asc(pluginSkills.name));
    const uses = await db.select().from(assistantPlugins).where(inArray(assistantPlugins.pluginId, ids));
    const assigned = await db.select().from(grants).where(inArray(grants.pluginId, ids));
    const servers = await db.select().from(pluginServers).where(inArray(pluginServers.pluginId, ids));
    const tools = await db
      .select({
        id: pluginTools.id,
        pluginId: pluginTools.pluginId,
        name: pluginTools.name,
        description: pluginTools.description,
        readOnly: pluginTools.readOnly,
        callers: pluginTools.callers,
      })
      .from(pluginTools)
      .where(inArray(pluginTools.pluginId, ids))
      .orderBy(asc(pluginTools.name));
    const accounts = await db
      .select({
        id: pluginAccounts.id,
        installationOnly: pluginAccounts.installationOnly,
        pluginId: pluginAccounts.pluginId,
        label: pluginAccounts.label,
        headers: pluginAccounts.headers,
        signIn: sql<boolean>`${pluginAccounts.signIn} is not null`,
        needsSignIn: pluginAccounts.needsSignIn,
      })
      .from(pluginAccounts)
      .where(inArray(pluginAccounts.pluginId, ids))
      .orderBy(asc(pluginAccounts.createdAt), asc(pluginAccounts.id));
    const targets = accounts.filter((a) => a.installationOnly);
    const installations = targets.length
      ? await db
          .select({
            id: managedPlugins.id,
            state: managedPlugins.state,
            desired: managedPlugins.desired,
            hasKey: sql<boolean>`${managedPlugins.credential} is not null`,
            rejected: managedPlugins.credentialRejected,
            image: managedPlugins.image,
            previousImage: managedPlugins.previousImage,
            policy: managedPlugins.policy,
            previousPolicy: managedPlugins.previousPolicy,
          })
          .from(managedPlugins)
          .where(
            and(
              eq(managedPlugins.owner, userId),
              inArray(
                managedPlugins.id,
                targets.map((t) => t.pluginId),
              ),
            ),
          )
      : [];
    const rules = tools.length
      ? await db
          .select()
          .from(pluginToolRules)
          .where(
            inArray(
              pluginToolRules.toolId,
              tools.map((tool) => tool.id),
            ),
          )
      : [];
    return rows.map((row) => {
      const server = servers.find((each) => each.pluginId === row.id);
      const target = targets.find((t) => t.pluginId === row.id);
      const release = installations.find((m) => m.id === row.id);
      const image = release && serving(release);
      const keyState: 'missing' | 'saved' | 'rejected' = !release?.hasKey
        ? 'missing'
        : release.rejected
          ? 'rejected'
          : 'saved';
      const blocked = this.blocked(row, server?.address);
      const icon = this.catalog.iconOf({
        ...(row.kind === 'github' && { source: row.source }),
        ...(server && { server: server.address }),
      });
      return {
        ...this.view(row, skills, uses),
        ...(target &&
          release && {
            installation: {
              target: target.id,
              ...attached(release),
              available: !!image && !this.catalog.managedBlocked(image),
              ...(attached(release).policy.settings && { keyState }),
              selections: Object.fromEntries(
                uses.filter((use) => use.pluginId === row.id).map((use) => [use.assistantId, use.managedSkills]),
              ),
            },
          }),
        ...(blocked && { blocked }),
        ...(icon && { icon }),
        ...(server && {
          accountGrants: Object.fromEntries(
            uses
              .filter((use) => use.pluginId === row.id)
              .map((use) => [
                use.assistantId,
                Object.fromEntries(
                  assigned
                    .filter((g) => g.pluginId === row.id && g.assistantId === use.assistantId)
                    .map((g) => [g.accountId, g.restrictions]),
                ),
              ]),
          ),
          server: {
            address: server.address,
            ...(server.address === `managed:${row.id}` && { managed: true }),
            accounts: accounts
              .filter((account) => account.pluginId === row.id && !account.installationOnly)
              .map(({ id, label, headers, signIn, needsSignIn }) => ({
                id,
                label,
                hasKey: headers !== null,
                signIn,
                needsSignIn,
                ...(server.program
                  ? { variables: headers ? Object.keys(this.box.openJson<Headers>(headers)) : [] }
                  : headers && { keyHeader: Object.keys(this.box.openJson<Headers>(headers))[0] }),
              })),
            ...(server.program && { program: server.program }),
            serverName: server.serverName,
            lastError: server.lastError,
            lastErrorAt: server.lastErrorAt?.toISOString() ?? null,
          },
          tools: tools
            .filter((tool) => tool.pluginId === row.id)
            .map(({ id, name, description, readOnly, callers }) => ({
              id,
              name,
              description,
              readOnly,
              ...(callers === 'views' && { onlyViews: true as const }),
              rules: Object.fromEntries(
                accounts
                  .filter((account) => account.pluginId === row.id)
                  .map((account) => [
                    account.id,
                    rules.find((rule) => rule.toolId === id && rule.accountId === account.id)?.rule ?? 'ask',
                  ]),
              ),
            })),
        }),
      };
    });
  }

  private view(
    row: typeof plugins.$inferSelect,
    skills: {
      pluginId: string;
      id: string;
      name: string;
      description: string;
      instructions: string;
      files: string[];
      lastUsedAt?: Date | null;
    }[],
    uses: { pluginId: string; assistantId: string }[],
  ): PluginView {
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      source: row.source,
      commit: row.commit,
      ...(row.origin.listed && { listed: true as const }),
      skills: skills
        .filter((skill) => skill.pluginId === row.id)
        .map(({ id, name, description, instructions, files, lastUsedAt }) => ({
          id,
          name,
          description,
          instructions,
          files,
          lastUsedAt: lastUsedAt?.toISOString() ?? null,
        })),
      ...(row.servers.length > 0 && { servers: row.servers }),
      assistants: uses.filter((use) => use.pluginId === row.id).map((use) => use.assistantId),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  // A server plugin, with the tools read from it. Under the person's row lock, as `create`.
  async addServer(
    userId: string,
    input: {
      name: string;
      // What the server calls itself, when that is another name.
      serverName?: string;
      address: string;
      headers: Headers | null;
      signIn?: SignedIn;
      label?: string;
      tools: ServerTool[];
      // A program, and the assistant that uses it from now on.
      program?: PluginProgram;
      assistantId?: string;
    },
    db: Reader = this.db,
  ): Promise<PluginResult> {
    return db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from "user" where id = ${userId} for no key update`);
      const owned = await tx.select({ slug: plugins.slug }).from(plugins).where(eq(plugins.userId, userId));
      if (owned.length >= PLUGINS_MAX) return { error: 'full' as const };
      const slug = slugFor(
        input.name,
        owned.map((row) => row.slug),
      );
      const [row] = await tx
        .insert(plugins)
        .values({
          ...(input.signIn?.managed && { id: input.signIn.managed.id }),
          userId,
          kind: 'server',
          name: input.name,
          source: input.address,
          slug,
        })
        .returning();
      if (!row) throw new Error('The plugin was not saved');
      await tx.insert(pluginServers).values({
        pluginId: row.id,
        address: input.address,
        serverName: input.serverName ?? input.name,
        ...(input.program && { program: input.program }),
      });
      if (input.assistantId)
        await tx.insert(assistantPlugins).values({ assistantId: input.assistantId, pluginId: row.id });
      const [account] = await tx
        .insert(pluginAccounts)
        .values({
          pluginId: row.id,
          label: input.label ?? '',
          headers: input.headers ? this.box.sealJson(input.headers) : null,
          signIn: input.signIn ? this.box.sealJson(input.signIn) : null,
        })
        .returning({ id: pluginAccounts.id });
      if (input.assistantId && account)
        await tx.insert(grants).values({ assistantId: input.assistantId, pluginId: row.id, accountId: account.id });
      if (input.tools.length > 0)
        await tx.insert(pluginTools).values(
          input.tools.map((tool) => ({
            pluginId: row.id,
            name: tool.name,
            description: tool.description,
            schema: tool.schema,
            readOnly: tool.readOnly,
            hash: tool.hash,
            view: tool.view,
            callers: tool.callers,
          })),
        );
      return { plugin: (await this.one(userId, row.id, tx)) as PluginView };
    });
  }

  // The server tools an assistant may be offered, by plugin slug then tool name, each with the
  // server's accounts it is not blocked on (oldest first) and its rule there. A tool blocked on every account is left
  // out, and so is a program's when the assistant has no computer.
  async serverTools(assistantId: string, db: Pick<Db, 'select'> = this.db) {
    const found = await db
      .select({
        id: pluginTools.id,
        address: pluginServers.address,
        pluginId: plugins.id,
        plugin: plugins.name,
        slug: plugins.slug,
        name: pluginTools.name,
        hash: pluginTools.hash,
        readOnly: pluginTools.readOnly,
      })
      .from(pluginTools)
      .innerJoin(plugins, eq(plugins.id, pluginTools.pluginId))
      .innerJoin(pluginServers, eq(pluginServers.pluginId, plugins.id))
      .innerJoin(assistantPlugins, eq(assistantPlugins.pluginId, plugins.id))
      .innerJoin(assistants, eq(assistants.id, assistantPlugins.assistantId))
      .where(
        and(
          eq(assistantPlugins.assistantId, assistantId),
          eq(assistants.userId, plugins.userId),
          or(isNull(pluginServers.program), this.computers.on ? eq(assistants.computer, true) : sql`false`),
          ne(pluginTools.callers, 'views'),
        ),
      )
      .orderBy(asc(plugins.slug), asc(pluginTools.name));
    const managedIds = found.filter((tool) => tool.address.startsWith('managed:')).map((tool) => tool.pluginId);
    const active = new Map<string, typeof managedPlugins.$inferSelect>();
    if (managedIds.length) {
      const rows = await db.select().from(managedPlugins).where(inArray(managedPlugins.id, managedIds));
      for (const row of rows) {
        const image = serving(row);
        if (image && !this.catalog.managedBlocked(image)) active.set(row.id, row);
      }
    }
    type OfferedTool = Omit<(typeof found)[number], 'address'> & { release?: PluginToolRelease };
    const tools = found.flatMap<OfferedTool>(({ address, ...tool }) => {
      if (this.catalog.blockedReason({ server: address })) return [];
      const row = active.get(tool.pluginId);
      if (!row) return address.startsWith('managed:') ? [] : [tool];
      const policy = servingPolicy(row);
      if (!policy) return [];
      if (policy.access === 'linked') return [tool];
      const keyed = Object.values(policy.settings ?? {})[0]?.tools.includes(tool.name);
      if (keyed && (!row.credential || row.credentialRejected)) return [];
      return [
        {
          ...tool,
          release: { image: attached(row).image, ...(keyed && { credentialRevision: row.credentialRevision }) },
        },
      ];
    });
    if (tools.length === 0) return [];
    const accounts = await db
      .select({
        id: pluginAccounts.id,
        pluginId: pluginAccounts.pluginId,
        label: pluginAccounts.label,
        restrictions: grants.restrictions,
      })
      .from(pluginAccounts)
      .innerJoin(grants, and(eq(grants.accountId, pluginAccounts.id), eq(grants.assistantId, assistantId)))
      .where(inArray(pluginAccounts.pluginId, [...new Set(tools.map((tool) => tool.pluginId))]))
      .orderBy(asc(pluginAccounts.createdAt), asc(pluginAccounts.id));
    const rules = await db
      .select()
      .from(pluginToolRules)
      .where(
        inArray(
          pluginToolRules.toolId,
          tools.map((tool) => tool.id),
        ),
      );
    const available = [];
    for (const tool of tools) {
      const targets = accounts
        .filter((account) => account.pluginId === tool.pluginId)
        .map((account) => ({
          id: account.id,
          label: account.label,
          ...permission(
            rules.find((rule) => rule.toolId === tool.id && rule.accountId === account.id)?.rule,
            account.restrictions[tool.id],
          ),
        }))
        .filter((account) => account.rule !== 'block');
      const row = active.get(tool.pluginId);
      const policy = row && servingPolicy(row);
      const configured = Object.values(policy?.configuration ?? {}).some((field) => field.tools.includes(tool.name));
      const usable: ChoiceAccount[] = [];
      for (const account of targets) {
        if (!configured || !row) {
          usable.push(account);
          continue;
        }
        const image = attached(row).image;
        const state = await configurationFor(db, {
          installation: tool.pluginId,
          account: account.id,
          assistant: assistantId,
          tool: tool.name,
          image,
        });
        if (!state) continue;
        const release = {
          ...tool.release,
          image,
          configuration: { assistant: assistantId, tool: tool.name, version: state.version },
        };
        usable.push({ ...account, release });
      }
      // Name a labeled account even when it is the only one this assistant may use.
      if (usable.length)
        available.push({ ...tool, accounts: usable, several: usable.some((account) => !!account.label) });
    }
    return available;
  }

  // The saved description and schema of server tools, by id.
  async toolDefinitions(ids: string[], db: Pick<Db, 'select'> = this.db) {
    type Definition = { description: string; schema: Record<string, unknown>; hash: string; view: string | null };
    if (ids.length === 0) return new Map<string, Definition>();
    const rows = await db
      .select({
        id: pluginTools.id,
        description: pluginTools.description,
        schema: pluginTools.schema,
        hash: pluginTools.hash,
        view: pluginTools.view,
      })
      .from(pluginTools)
      .where(inArray(pluginTools.id, ids));
    return new Map<string, Definition>(rows.map(({ id, ...definition }) => [id, definition]));
  }

  // Keeps the view of a reply's call; its page once, however many calls show it.
  async keepView(messageId: string, view: KeptView): Promise<string> {
    const csp = JSON.stringify(view.page.csp);
    const hash = createHash('sha256').update(`${csp}\n${view.page.html}`).digest('hex');
    const [page] = await this.db
      .insert(pluginViewPages)
      .values({ pluginId: view.pluginId, hash, html: view.page.html, csp: view.page.csp })
      // Nothing changes, but the row is given back.
      .onConflictDoUpdate({ target: [pluginViewPages.pluginId, pluginViewPages.hash], set: { hash } })
      .returning({ id: pluginViewPages.id });
    const [row] = await this.db
      .insert(pluginViews)
      .values({
        messageId,
        pageId: page?.id ?? '',
        tool: view.tool,
        accountId: view.accountId,
        input: view.input,
        result: view.result,
      })
      .returning({ id: pluginViews.id });
    if (!row) throw new Error('The view was not kept');
    // Pages of the plugin that no reply shows any more: a server may give another page for each call.
    await this.db
      .delete(pluginViewPages)
      .where(
        and(
          eq(pluginViewPages.pluginId, view.pluginId),
          sql`not exists (select 1 from ${pluginViews} where ${pluginViews.pageId} = ${pluginViewPages.id})`,
        ),
      );
    return row.id;
  }

  // A view in a chat of this person: gone with its message or its plugin, and not shown while the catalog blocks the
  // plugin.
  async shownView(userId: string, id: string) {
    const [row] = await this.db
      .select({
        plugin: plugins.name,
        address: pluginServers.address,
        tool: pluginViews.tool,
        input: pluginViews.input,
        result: pluginViews.result,
        pageId: pluginViews.pageId,
      })
      .from(pluginViews)
      .innerJoin(pluginViewPages, eq(pluginViewPages.id, pluginViews.pageId))
      .innerJoin(plugins, eq(plugins.id, pluginViewPages.pluginId))
      .innerJoin(pluginServers, eq(pluginServers.pluginId, plugins.id))
      .where(and(eq(pluginViews.id, id), eq(plugins.userId, userId)));
    if (!row) return null;
    this.refuseBlocked({ server: row.address });
    return row;
  }

  // The tool that a view of this person calls: only one of its own server that the server lets views call, on the
  // account of the view's own call. Null when there is none, or the account is gone.
  async viewTool(userId: string, id: string, name: string) {
    const [row] = await this.db
      .select({
        assistantId: writerId,
        restrictions: grants.restrictions,
        pluginId: plugins.id,
        plugin: plugins.name,
        toolId: pluginTools.id,
        callers: pluginTools.callers,
        hash: pluginTools.hash,
        tool: pluginTools.name,
        readOnly: pluginTools.readOnly,
        accountId: pluginAccounts.id,
        account: pluginAccounts.label,
        rule: pluginToolRules.rule,
      })
      .from(pluginViews)
      .innerJoin(messages, eq(messages.id, pluginViews.messageId))
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .innerJoin(pluginAccounts, eq(pluginAccounts.id, pluginViews.accountId))
      .innerJoin(grants, and(eq(grants.accountId, pluginAccounts.id), eq(grants.assistantId, writerId)))
      .innerJoin(plugins, eq(plugins.id, pluginAccounts.pluginId))
      .innerJoin(pluginTools, and(eq(pluginTools.pluginId, plugins.id), eq(pluginTools.name, name)))
      .leftJoin(
        pluginToolRules,
        and(eq(pluginToolRules.toolId, pluginTools.id), eq(pluginToolRules.accountId, pluginAccounts.id)),
      )
      .where(and(eq(pluginViews.id, id), eq(plugins.userId, userId), ne(pluginTools.callers, 'assistant')));
    return row ? { ...row, ...permission(row.rule, row.restrictions[row.toolId]) } : null;
  }

  async viewPage(userId: string, id: string): Promise<ViewPage | null> {
    const view = await this.shownView(userId, id);
    if (!view) return null;
    const [page] = await this.db
      .select({ html: pluginViewPages.html, csp: pluginViewPages.csp })
      .from(pluginViewPages)
      .where(eq(pluginViewPages.id, view.pageId));
    return page ?? null;
  }

  // Check the live grant before releasing credentials. A queued call may have been offered a
  // more permissive rule or an older tool definition. Legacy calls require a single account.
  async accountFor(
    userId: string,
    assistantId: string,
    pluginId: string,
    accountId: string | null,
    choice?: Pick<ServerChoice, 'toolId' | 'tool' | 'hash' | 'readOnly' | 'release'>,
    offered?: Pick<ChoiceAccount, 'rule' | 'onceOnly' | 'release'>,
    caller: 'assistant' | 'view' = 'assistant',
  ): Promise<Reached | null> {
    const grant = () => this.currentGrant(userId, assistantId, pluginId, accountId, caller, choice, offered);
    const row = await grant();
    if (!row) return null;
    const expected = offered?.release ?? choice?.release;
    let configurationVersion: string | undefined;
    let prepare = (access: Access) => access;
    if (choice && row.address.startsWith('managed:')) {
      const install = await this.managed.get(userId, pluginId);
      const image = install && serving(install);
      if (!image || !install || this.catalog.managedBlocked(image)) return null;
      const fields = servingPolicy(install)?.configuration;
      const configured = Object.values(fields ?? {}).some((field) => field.tools.includes(choice.tool));
      if (configured) {
        if (!accountId) return null;
        const read = async () => {
          if (!(await grant()) || this.catalog.managedBlocked(image)) return null;
          return configurationFor(this.db, {
            installation: pluginId,
            account: accountId,
            assistant: assistantId,
            tool: choice.tool,
            image,
          });
        };
        const state = await read();
        const pin = expected?.configuration;
        if (
          !state ||
          (caller !== 'view' &&
            (expected?.image !== image ||
              pin?.assistant !== assistantId ||
              pin.tool !== choice.tool ||
              pin.version !== state.version))
        )
          return null;
        prepare = (access) => configuredAccess(access, choice.tool, state.version, read);
        configurationVersion = `${image}:${state.version}`;
      } else if (expected?.configuration) return null;
    }
    if (row.installationOnly) {
      if (!accountId || row.address !== `managed:${pluginId}` || row.signIn || row.headers || row.program) return null;
      if (choice && caller === 'assistant' && !choice.release) return null;
      const access = await installationAccess({
        db: this.db,
        box: this.box,
        managed: this.managed,
        owner: userId,
        id: pluginId,
        tool: choice?.tool,
        expected,
        authorized: async () => (await grant())?.installationOnly === true,
      });
      return access ? { address: row.address, access: prepare(access), configurationVersion } : null;
    }
    return {
      address: row.address,
      access: prepare(await this.accessOf(row)),
      program: row.program,
      configurationVersion,
    };
  }

  private async currentGrant(
    userId: string,
    assistantId: string,
    pluginId: string,
    accountId: string | null,
    caller: 'assistant' | 'view',
    choice?: Pick<ServerChoice, 'toolId' | 'tool' | 'hash' | 'readOnly'>,
    offered?: Pick<ChoiceAccount, 'rule' | 'onceOnly'>,
  ) {
    const [row] = await this.db
      .select({
        id: pluginAccounts.id,
        installationOnly: pluginAccounts.installationOnly,
        restrictions: grants.restrictions,
        rule: pluginToolRules.rule,
        address: pluginServers.address,
        program: pluginServers.program,
        headers: pluginAccounts.headers,
        signIn: sql<boolean>`${pluginAccounts.signIn} is not null`,
      })
      .from(pluginAccounts)
      .innerJoin(pluginServers, eq(pluginServers.pluginId, pluginAccounts.pluginId))
      .innerJoin(plugins, eq(plugins.id, pluginAccounts.pluginId))
      .innerJoin(grants, and(eq(grants.accountId, pluginAccounts.id), eq(grants.assistantId, assistantId)))
      .innerJoin(assistants, and(eq(assistants.id, grants.assistantId), eq(assistants.userId, plugins.userId)))
      .leftJoin(
        pluginTools,
        choice ? and(eq(pluginTools.id, choice.toolId), eq(pluginTools.pluginId, plugins.id)) : sql`false`,
      )
      .leftJoin(
        pluginToolRules,
        and(eq(pluginToolRules.toolId, pluginTools.id), eq(pluginToolRules.accountId, pluginAccounts.id)),
      )
      .where(
        and(
          choice
            ? and(
                eq(pluginTools.hash, choice.hash),
                eq(pluginTools.name, choice.tool),
                eq(pluginTools.readOnly, !!choice.readOnly),
                ne(pluginTools.callers, caller === 'view' ? 'assistant' : 'views'),
              )
            : undefined,
          or(isNull(pluginServers.program), this.computers.on ? eq(assistants.computer, true) : sql`false`),
          accountId
            ? eq(pluginAccounts.id, accountId)
            : and(
                eq(pluginAccounts.installationOnly, false),
                sql`(select count(*) from plugin_accounts where plugin_id = ${pluginId}) = 1`,
              ),
          eq(plugins.id, pluginId),
          eq(plugins.userId, userId),
        ),
      )
      .orderBy(asc(pluginAccounts.createdAt), asc(pluginAccounts.id))
      .limit(1);
    if (!row || this.catalog.blockedReason({ server: row.address })) return null;
    if (choice) {
      const current = permission(row.rule, row.restrictions[choice.toolId]);
      if (
        current.rule === 'block' ||
        (current.onceOnly && !offered?.onceOnly) ||
        (current.rule === 'ask' && offered?.rule === 'allow')
      )
        return null;
    }
    return row;
  }

  async eventAccounts(userId: string, assistantId: string, accountId?: string) {
    return this.db
      .select({
        pluginId: plugins.id,
        plugin: plugins.name,
        accountId: grants.accountId,
        account: pluginAccounts.label,
      })
      .from(grants)
      .innerJoin(plugins, eq(plugins.id, grants.pluginId))
      .innerJoin(pluginServers, eq(pluginServers.pluginId, plugins.id))
      .innerJoin(pluginAccounts, eq(pluginAccounts.id, grants.accountId))
      .where(
        and(
          eq(plugins.userId, userId),
          eq(grants.assistantId, assistantId),
          isNull(pluginServers.program),
          accountId ? eq(grants.accountId, accountId) : undefined,
        ),
      )
      .orderBy(asc(plugins.name), asc(pluginAccounts.label));
  }

  // Event types can differ between accounts. Never discover with another account's token.
  async eventsFor(userId: string, assistantId: string, pluginId: string, accountId: string, signal?: AbortSignal) {
    const account = await this.accountFor(userId, assistantId, pluginId, accountId);
    if (!account) return null;
    if (account.program) return [];
    return readEvents(account.address, account.access, signal, this.config.WEB_ALLOW_LOOPBACK === true);
  }

  async streamFor(
    userId: string,
    assistantId: string,
    pluginId: string,
    accountId: string,
    source: EventSource,
    cursor: string | null,
    commit: CommitEvents,
    signal?: AbortSignal,
  ) {
    if (!accountId) return null;
    const account = await this.accountFor(userId, assistantId, pluginId, accountId);
    if (!account || account.program) return null;
    return streamEvents(
      account.address,
      account.access,
      source,
      cursor,
      commit,
      signal,
      this.config.WEB_ALLOW_LOOPBACK === true,
    );
  }

  async pollFor(
    userId: string,
    assistantId: string,
    pluginId: string,
    accountId: string,
    source: EventSource,
    cursor: string | null,
    signal?: AbortSignal,
  ) {
    if (!accountId) return null;
    const account = await this.accountFor(userId, assistantId, pluginId, accountId);
    if (!account || account.program) return null;
    return pollEvents(account.address, account.access, source, cursor, signal, this.config.WEB_ALLOW_LOOPBACK === true);
  }

  // How a connection to an account proves who it is: its key, or its sign-in (refreshed when due).
  private async accessOf(row: { id: string; headers: string | null; signIn: boolean }): Promise<Access> {
    if (row.signIn) return (await this.signIns.accountAccess(row.id)) ?? { headers: {} };
    return { headers: row.headers ? this.box.openJson<Headers>(row.headers) : {} };
  }

  // The person's answer to a server's question, as it waits in the database.
  sealAnswer = (answer: QuestionAnswer): string => this.box.sealJson(answer);
  openAnswer = (sealed: string): QuestionAnswer => this.box.openJson<QuestionAnswer>(sealed);

  // The key values and tokens of the accounts of the servers an assistant uses, to take out of what tools give the
  // model.
  async serverSecrets(assistantId: string): Promise<string[]> {
    const rows = await this.db
      .select({
        headers: pluginAccounts.headers,
        signIn: pluginAccounts.signIn,
        program: pluginServers.program,
        credential: managedPlugins.credential,
      })
      .from(pluginAccounts)
      .innerJoin(pluginServers, eq(pluginServers.pluginId, pluginAccounts.pluginId))
      .innerJoin(grants, eq(grants.accountId, pluginAccounts.id))
      .innerJoin(plugins, eq(plugins.id, grants.pluginId))
      .innerJoin(assistants, and(eq(assistants.id, grants.assistantId), eq(assistants.userId, plugins.userId)))
      .leftJoin(
        managedPlugins,
        and(
          eq(managedPlugins.id, plugins.id),
          eq(managedPlugins.owner, plugins.userId),
          eq(pluginAccounts.installationOnly, true),
        ),
      )
      .where(eq(grants.assistantId, assistantId));
    return rows.flatMap((row) => {
      if (row.credential) {
        try {
          return [this.box.open(row.credential)];
        } catch {
          return [];
        }
      }
      if (row.signIn)
        try {
          const { tokens, client } = this.box.openJson<SignedIn>(row.signIn);
          return [tokens.access_token, tokens.refresh_token, client.client_secret].filter(
            (value): value is string => typeof value === 'string' && value.length >= 8,
          );
        } catch {
          return [];
        }
      if (!row.headers) return secretsIn({}, row.program?.args);
      try {
        if (row.program) return secretsIn(this.box.openJson<Headers>(row.headers), row.program.args);
        return Object.values(this.box.openJson<Headers>(row.headers)).flatMap((value) => [
          value,
          ...(value.split(/\s+/).slice(1) as string[]),
        ]);
      } catch {
        return [];
      }
    });
  }

  // Prefer a program account whose credentials may be used on an available computer.
  async ownServer(userId: string, pluginId: string): Promise<(Reached & { accountId: string }) | null> {
    const [row] = await this.db
      .select({
        id: pluginAccounts.id,
        address: pluginServers.address,
        program: pluginServers.program,
        headers: pluginAccounts.headers,
        signIn: sql<boolean>`${pluginAccounts.signIn} is not null`,
      })
      .from(pluginServers)
      .innerJoin(plugins, eq(plugins.id, pluginServers.pluginId))
      .innerJoin(pluginAccounts, eq(pluginAccounts.pluginId, pluginServers.pluginId))
      .where(
        and(
          eq(pluginServers.pluginId, pluginId),
          eq(plugins.userId, userId),
          eq(pluginAccounts.installationOnly, false),
        ),
      )
      .orderBy(
        sql`(${pluginServers.program} is not null and exists (
          select 1 from ${grants} g join ${assistants} s on s.id = g.assistant_id
          where g.account_id = ${pluginAccounts.id} and s.user_id = ${userId} and s.computer
        )) desc`,
        // One that must sign in again only when there is no other.
        asc(pluginAccounts.needsSignIn),
        asc(pluginAccounts.createdAt),
        asc(pluginAccounts.id),
      )
      .limit(1);
    if (!row) return null;
    this.refuseBlocked({ server: row.address });
    return { accountId: row.id, address: row.address, access: await this.accessOf(row), program: row.program };
  }

  // The assistant whose computer runs a program to read its tools: one that uses it and has a computer. Null with none.
  async programHost(userId: string, pluginId: string, accountId?: string): Promise<string | null> {
    const [row] = await this.db
      .select({ id: assistants.id })
      .from(grants)
      .innerJoin(assistants, eq(assistants.id, grants.assistantId))
      .where(
        and(
          eq(grants.pluginId, pluginId),
          accountId ? eq(grants.accountId, accountId) : undefined,
          eq(assistants.userId, userId),
          eq(assistants.computer, true),
        ),
      )
      .orderBy(asc(assistants.createdAt))
      .limit(1);
    return row?.id ?? null;
  }

  // Whether an assistant is the person's and has a computer.
  async hasComputer(userId: string, assistantId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ computer: assistants.computer })
      .from(assistants)
      .where(and(eq(assistants.id, assistantId), eq(assistants.userId, userId)));
    return this.computers.on && row?.computer === true;
  }

  // Refuses, with why, what the catalog blocks.
  refuseBlocked(plugin: { server?: string; source?: string }): void {
    const reason = this.catalog.blockedReason(plugin);
    if (reason) throw new ForbiddenException('plugins.blocked', { reason });
  }

  // A new sign-in of an account (its sign-in expired, or it had a key): its key is no longer sent.
  async signInAgain(
    userId: string,
    pluginId: string,
    accountId: string,
    signIn: SignedIn,
    db: Reader = this.db,
  ): Promise<AccountResult> {
    return db.transaction(async (tx) => {
      const accounts = await this.accountsLocked(tx, userId, pluginId);
      if (!accounts?.some((account) => account.id === accountId)) return { error: 'gone' as const };
      await tx
        .update(pluginAccounts)
        .set({ signIn: this.box.sealJson(signIn), headers: null, needsSignIn: false, toldAt: null })
        .where(eq(pluginAccounts.id, accountId));
      await tx.update(plugins).set({ updatedAt: new Date() }).where(eq(plugins.id, pluginId));
      return { plugin: (await this.one(userId, pluginId, tx)) as PluginView };
    });
  }

  // A server's accounts, oldest first, under the plugin's row lock; null when it is not the person's.
  private async accountsLocked(tx: Tx, userId: string, pluginId: string) {
    const [owned] = await tx
      .select({ id: plugins.id })
      .from(plugins)
      .where(and(eq(plugins.id, pluginId), eq(plugins.userId, userId), eq(plugins.kind, 'server')))
      .for('update');
    if (!owned) return null;
    const accounts = await tx
      .select({ id: pluginAccounts.id, label: pluginAccounts.label, installationOnly: pluginAccounts.installationOnly })
      .from(pluginAccounts)
      .where(eq(pluginAccounts.pluginId, pluginId))
      .orderBy(asc(pluginAccounts.createdAt), asc(pluginAccounts.id));
    return accounts.some((account) => account.installationOnly) ? null : accounts;
  }

  // Adds an account of a server, with its key. With an unlabelled one so far, `firstLabel` labels it. Labels differ in
  // more than their case.
  async addAccount(
    userId: string,
    pluginId: string,
    input: { label: string; headers: Headers | null; signIn?: SignedIn; firstLabel?: string },
    db: Reader = this.db,
  ): Promise<AccountResult> {
    return db.transaction(async (tx) => {
      const accounts = await this.accountsLocked(tx, userId, pluginId);
      if (!accounts) return { error: 'gone' as const };
      if (accounts.length >= ACCOUNTS_MAX) return { error: 'full' as const };
      const unlabelled = accounts.find((account) => account.label === '');
      if (unlabelled && !input.firstLabel) return { error: 'firstLabel' as const };
      const labels = [...accounts.filter((account) => account.label).map((account) => account.label), input.label];
      if (unlabelled && input.firstLabel) labels.push(input.firstLabel);
      if (new Set(labels.map((label) => label.toLowerCase())).size < labels.length) return { error: 'taken' as const };
      if (unlabelled && input.firstLabel)
        await tx.update(pluginAccounts).set({ label: input.firstLabel }).where(eq(pluginAccounts.id, unlabelled.id));
      await tx.insert(pluginAccounts).values({
        pluginId,
        label: input.label,
        headers: input.headers ? this.box.sealJson(input.headers) : null,
        signIn: input.signIn ? this.box.sealJson(input.signIn) : null,
      });
      await tx.update(plugins).set({ updatedAt: new Date() }).where(eq(plugins.id, pluginId));
      return { plugin: (await this.one(userId, pluginId, tx)) as PluginView };
    });
  }

  async managedCredential(owner: string, id: string, accountId: string, db: Reader = this.db) {
    const [row] = await db
      .select({ signIn: pluginAccounts.signIn })
      .from(pluginAccounts)
      .innerJoin(plugins, eq(plugins.id, pluginAccounts.pluginId))
      .where(and(eq(plugins.userId, owner), eq(plugins.id, id), eq(pluginAccounts.id, accountId)));
    const saved = row?.signIn ? this.box.openJson<SignedIn>(row.signIn) : null;
    return saved?.managed?.owner === owner && saved.managed.id === id ? saved : null;
  }

  // Serialize the first account, subsequent additions and reconnects against pause, removal and replacement.
  async pairAccount(
    owner: string,
    id: string,
    input: ManagedPair,
    signIn: SignedIn,
    name: string,
    read: { name: string; tools: ServerTool[] },
    cleanup: string,
    valid: () => boolean,
  ) {
    return this.db.transaction(async (tx) => {
      if ('accountId' in input)
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`plugin-account:${input.accountId}`}))`);
      const [installation] = await tx
        .select()
        .from(managedPlugins)
        .where(and(eq(managedPlugins.id, id), eq(managedPlugins.userId, owner)))
        .for('update');
      if (
        installation?.state !== 'running' ||
        installation.policy.access !== 'linked' ||
        installation.desired !== 'running' ||
        installation.revision !== input.revision ||
        this.catalog.managedBlocked(installation.image) ||
        !valid()
      )
        throw new ConflictException('plugins.managedChanged');
      if ('accountId' in input) {
        const accountId = input.accountId;
        const previous = await this.managedCredential(owner, id, accountId, tx);
        if (!previous || previous.client.client_id !== signIn.client.client_id || !valid())
          throw new ConflictException('plugins.managedChanged');
        const result = await this.signInAgain(owner, id, accountId, signIn, tx);
        if (!('error' in result)) await this.revocations.accept(tx, cleanup, previous);
        return result;
      }
      const address = `managed:${id}`;
      const existing = await this.one(owner, id, tx);
      if (existing) {
        const result = await this.addAccount(owner, id, { label: input.label, headers: null, signIn }, tx);
        if (!('error' in result)) await this.revocations.accept(tx, cleanup);
        return result;
      }
      const result = await this.addServer(
        owner,
        { address, name, label: input.label, headers: null, signIn, serverName: read.name, tools: read.tools },
        tx,
      );
      const plugin = savedPlugin(result);
      await this.revocations.accept(tx, cleanup);
      return { plugin };
    });
  }

  async renameAccount(userId: string, pluginId: string, accountId: string, label: string): Promise<AccountResult> {
    return this.db.transaction(async (tx) => {
      const accounts = await this.accountsLocked(tx, userId, pluginId);
      if (!accounts?.some((account) => account.id === accountId)) return { error: 'gone' as const };
      if (accounts.some((account) => account.id !== accountId && account.label.toLowerCase() === label.toLowerCase()))
        return { error: 'taken' as const };
      await tx.update(pluginAccounts).set({ label }).where(eq(pluginAccounts.id, accountId));
      await tx.update(plugins).set({ updatedAt: new Date() }).where(eq(plugins.id, pluginId));
      return { plugin: (await this.one(userId, pluginId, tx)) as PluginView };
    });
  }

  // Gives an account another key (a program's account: other variables). Its label and rules stay. One that is signed
  // in is signed in again instead.
  async changeKey(
    userId: string,
    pluginId: string,
    accountId: string,
    headers: Headers | null,
  ): Promise<AccountResult> {
    return this.db.transaction(async (tx) => {
      const accounts = await this.accountsLocked(tx, userId, pluginId);
      if (!accounts?.some((account) => account.id === accountId)) return { error: 'gone' as const };
      const changed = await tx
        .update(pluginAccounts)
        .set({ headers: headers ? this.box.sealJson(headers) : null, needsSignIn: false, toldAt: null })
        .where(and(eq(pluginAccounts.id, accountId), isNull(pluginAccounts.signIn)))
        .returning({ id: pluginAccounts.id });
      if (changed.length === 0) return { error: 'signedIn' as const };
      // The last problem was about the old key: of this account, or of the only one.
      const [named] = await tx.select({ name: plugins.name }).from(plugins).where(eq(plugins.id, pluginId));
      const label = accounts.find((account) => account.id === accountId)?.label;
      await tx
        .update(pluginServers)
        .set({ lastError: null, lastErrorAt: null })
        .where(
          and(
            eq(pluginServers.pluginId, pluginId),
            accounts.length > 1
              ? sql`starts_with(${pluginServers.lastError}, ${`${named?.name} (${label})`})`
              : undefined,
          ),
        );
      await tx.update(plugins).set({ updatedAt: new Date() }).where(eq(plugins.id, pluginId));
      return { plugin: (await this.one(userId, pluginId, tx)) as PluginView };
    });
  }

  // Removes an account and its rules; a server keeps at least one.
  async removeAccount(
    userId: string,
    pluginId: string,
    accountId: string,
    cancelPairing?: () => void,
  ): Promise<AccountResult> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`plugin-account:${accountId}`}))`);
      const accounts = await this.accountsLocked(tx, userId, pluginId);
      if (!accounts?.some((account) => account.id === accountId)) return { error: 'gone' as const };
      const managed = await this.managedCredential(userId, pluginId, accountId, tx);
      if (managed) {
        if (!cancelPairing) throw new ConflictException('plugins.managedChanged');
        cancelPairing();
        await this.revocations.disconnect(tx, userId, pluginId, accountId, managed);
      }
      if (accounts.length === 1 && !managed) return { error: 'last' as const };
      await revokeEvents(tx, userId, pluginId, { accountId });
      await tx.delete(pluginAccounts).where(eq(pluginAccounts.id, accountId));
      await tx
        .delete(assistantPlugins)
        .where(
          and(
            eq(assistantPlugins.pluginId, pluginId),
            sql`not exists (select 1 from ${grants} g where g.plugin_id = ${pluginId} and g.assistant_id = ${assistantPlugins.assistantId})`,
          ),
        );
      await tx.update(plugins).set({ updatedAt: new Date() }).where(eq(plugins.id, pluginId));
      const plugin = (await this.one(userId, pluginId, tx)) as PluginView;
      if (managed && accounts.length === 1)
        await tx.delete(plugins).where(and(eq(plugins.id, pluginId), eq(plugins.source, `managed:${pluginId}`)));
      return { plugin };
    });
  }

  // A server's saved tools, to compare with what it holds now.
  savedTools(pluginId: string) {
    return this.db
      .select({
        name: pluginTools.name,
        description: pluginTools.description,
        hash: pluginTools.hash,
        readOnly: pluginTools.readOnly,
        view: pluginTools.view,
        callers: pluginTools.callers,
      })
      .from(pluginTools)
      .where(eq(pluginTools.pluginId, pluginId));
  }

  // Saves a server's tools as they are now: new and changed ones ask again (their rule goes back to Ask), gone ones
  // are removed, the rest keep their rule. A reply that began before and is rebuilt finds a changed tool gone.
  // `program`: a program's other version, whose tools these are, with its page.
  async acceptTools(
    userId: string,
    pluginId: string,
    read: {
      name: string;
      tools: ServerTool[];
      program?: PluginProgram;
      address?: string;
      release?: { revision: number; image: string };
    },
  ) {
    return this.db.transaction(async (tx) => {
      if (read.release) {
        const [row] = await tx
          .select()
          .from(managedPlugins)
          .where(
            and(
              eq(managedPlugins.id, pluginId),
              eq(managedPlugins.owner, userId),
              eq(managedPlugins.revision, read.release.revision),
            ),
          )
          .for('share');
        const image = row && serving(row);
        if (!row || image !== read.release.image || !servingPolicy(row) || this.catalog.managedBlocked(image))
          throw new ConflictException('plugins.managedChanged');
      }
      const [owned] = await tx
        .select({ id: plugins.id })
        .from(plugins)
        .where(and(eq(plugins.id, pluginId), eq(plugins.userId, userId)))
        .for('update');
      if (!owned) return null;
      const saved = await tx
        .select({
          id: pluginTools.id,
          name: pluginTools.name,
          hash: pluginTools.hash,
          readOnly: pluginTools.readOnly,
          view: pluginTools.view,
          callers: pluginTools.callers,
        })
        .from(pluginTools)
        .where(eq(pluginTools.pluginId, pluginId));
      const gone = saved.filter((tool) => !read.tools.some((each) => each.name === tool.name)).map((tool) => tool.id);
      if (gone.length > 0) {
        await tx.delete(pluginTools).where(inArray(pluginTools.id, gone));
        await tx
          .update(grants)
          .set({
            restrictions: sql`${grants.restrictions} - ARRAY[${sql.join(
              gone.map((id) => sql`${id}`),
              sql`, `,
            )}]::text[]`,
          })
          .where(eq(grants.pluginId, pluginId));
      }
      for (const tool of read.tools) {
        const before = saved.find((each) => each.name === tool.name);
        const same = before?.hash === tool.hash && before.readOnly === tool.readOnly && before.callers === tool.callers;
        if (same && before.view === tool.view) continue;
        const values = {
          description: tool.description,
          schema: tool.schema,
          readOnly: tool.readOnly,
          hash: tool.hash,
          view: tool.view,
          callers: tool.callers,
        };
        if (before) {
          await tx.update(pluginTools).set(values).where(eq(pluginTools.id, before.id));
          // Another view changes nothing that a call does.
          if (!same)
            await tx
              .delete(pluginToolRules)
              .where(
                and(
                  eq(pluginToolRules.toolId, before.id),
                  read.release ? eq(pluginToolRules.rule, 'allow') : undefined,
                ),
              );
        } else await tx.insert(pluginTools).values({ ...values, pluginId, name: tool.name });
      }
      await tx
        .update(pluginServers)
        .set({ serverName: read.name, ...(read.program && { program: read.program, address: read.address }) })
        .where(eq(pluginServers.pluginId, pluginId));
      if (read.address) await tx.update(plugins).set({ source: read.address }).where(eq(plugins.id, pluginId));
      await tx.update(plugins).set({ updatedAt: new Date() }).where(eq(plugins.id, pluginId));
      return (await this.one(userId, pluginId, tx)) as PluginView;
    });
  }

  // Sets what a call of one of the person's server tools does on one of its accounts. False when either is not theirs.
  async setRule(
    userId: string,
    pluginId: string,
    toolId: string,
    accountId: string,
    rule: ToolRule,
    view?: { assistant: string; version: string },
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [release] = await tx
        .select()
        .from(managedPlugins)
        .where(and(eq(managedPlugins.id, pluginId), eq(managedPlugins.owner, userId)))
        .for('update');
      const [both] = await tx
        .select({ id: pluginTools.id, name: pluginTools.name })
        .from(pluginTools)
        .innerJoin(plugins, eq(plugins.id, pluginTools.pluginId))
        .innerJoin(pluginAccounts, and(eq(pluginAccounts.pluginId, plugins.id), eq(pluginAccounts.id, accountId)))
        .where(and(eq(pluginTools.id, toolId), eq(plugins.id, pluginId), eq(plugins.userId, userId)));
      if (!both) return false;
      if (view) {
        const image = release && serving(release);
        if (!image || this.catalog.managedBlocked(image)) throw new ConflictException('plugins.managedChanged');
        const state = await configurationFor(tx, {
          installation: pluginId,
          account: accountId,
          assistant: view.assistant,
          tool: both.name,
          image,
        });
        if (!state || `${image}:${state.version}` !== view.version)
          throw new ConflictException('plugins.managedChanged');
      }
      if (release?.policy.access === 'installation' && rule !== 'block') {
        const image = serving(release);
        if (!image || this.catalog.managedBlocked(image)) {
          const [saved] = await tx
            .select()
            .from(pluginToolRules)
            .where(and(eq(pluginToolRules.toolId, toolId), eq(pluginToolRules.accountId, accountId)));
          const prior = saved?.rule ?? 'ask';
          if (prior !== rule && (rule === 'allow' || prior === 'block'))
            throw new ConflictException('plugins.managedChanged');
        }
      }
      await tx
        .insert(pluginToolRules)
        .values({ toolId, accountId, rule })
        .onConflictDoUpdate({ target: [pluginToolRules.toolId, pluginToolRules.accountId], set: { rule } });
      return true;
    });
  }

  // The last error a call to a server met, or null once a call worked again.
  // `of`: with several accounts, a call that worked clears only an error that begins with these words (its account's).
  // `account`: the one that the call used. One whose key the server refused needs a new key, until a call works; a
  // signed-in one is marked where its sign-in ends (sign-in.ts).
  async noteServer(pluginId: string, error: string | null, of?: string, account?: NotedAccount): Promise<void> {
    if (account?.id && (account.badKey || !error))
      await this.db
        .update(pluginAccounts)
        .set({ needsSignIn: error !== null, toldAt: null })
        .where(
          and(
            eq(pluginAccounts.id, account.id),
            eq(pluginAccounts.installationOnly, false),
            isNull(pluginAccounts.signIn),
            eq(pluginAccounts.needsSignIn, error === null),
          ),
        );
    await this.db
      .update(pluginServers)
      .set({ lastError: error, lastErrorAt: error ? new Date() : null })
      .where(
        and(
          eq(pluginServers.pluginId, pluginId),
          error ? undefined : sql`${pluginServers.lastError} is not null`,
          !error && of ? sql`starts_with(${pluginServers.lastError}, ${of})` : undefined,
        ),
      );
  }

  async one(userId: string, id: string, db: Reader = this.db): Promise<PluginView | null> {
    return (await this.list(userId, db, id))[0] ?? null;
  }

  // A plugin the person writes, or (`from`) one read from GitHub at a commit. Under the person's row lock, so that the
  // limit holds when two are added at once.
  async create(
    userId: string,
    input: { name: string; skills: SkillRows },
    from?: { source: string; commit: string; servers: PackageServer[]; origin?: Origin },
    db: Reader = this.db,
  ): Promise<PluginResult> {
    return db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from "user" where id = ${userId} for no key update`);
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(plugins)
        .where(eq(plugins.userId, userId));
      if ((count?.n ?? 0) >= PLUGINS_MAX) return { error: 'full' as const };
      const [row] = await tx
        .insert(plugins)
        .values({ userId, kind: from ? 'github' : 'own', name: input.name, ...from })
        .returning();
      if (!row) throw new Error('The plugin was not saved');
      if (input.skills.length > 0)
        await tx
          .insert(pluginSkills)
          .values(input.skills.map((skill) => ({ ...skill, files: skill.files ?? {}, pluginId: row.id })));
      return { plugin: (await this.one(userId, row.id, tx)) as PluginView };
    });
  }

  // Changes a plugin the person wrote. A skill keeps its id while it keeps its name. Refused when a new name is one
  // that another plugin of an assistant using this one already has. Null: no such plugin of the person's own.
  async update(userId: string, id: string, input: OwnPluginInput, db: Reader = this.db): Promise<PluginResult | null> {
    return db.transaction(async (tx) => {
      const [row] = await tx
        .select({ id: plugins.id })
        .from(plugins)
        .where(and(eq(plugins.id, id), eq(plugins.userId, userId), eq(plugins.kind, 'own')))
        .for('update');
      if (!row) return null;
      const clash = await this.replaceSkills(tx, id, input.skills);
      if (clash) return { error: 'clash' as const, clash };
      await tx.update(plugins).set({ name: input.name, updatedAt: new Date() }).where(eq(plugins.id, id));
      return { plugin: (await this.one(userId, id, tx)) as PluginView };
    });
  }

  // Puts these skills in place of a plugin's own, changing nothing when one's name is taken on an assistant.
  private async replaceSkills(tx: Tx, id: string, skills: SkillRows): Promise<Clash | null> {
    const users = await tx
      .select({ id: assistantPlugins.assistantId })
      .from(assistantPlugins)
      .where(eq(assistantPlugins.pluginId, id));
    const names = skills.map((skill) => skill.name);
    for (const assistant of users) {
      const clash = await this.clash(tx, assistant.id, id, names);
      if (clash) return clash;
    }
    await tx.delete(pluginSkills).where(and(eq(pluginSkills.pluginId, id), notInArray(pluginSkills.name, names)));
    for (const { name, description, instructions, files = {} } of skills)
      await tx
        .insert(pluginSkills)
        .values({ pluginId: id, name, description, instructions, files })
        .onConflictDoUpdate({
          target: [pluginSkills.pluginId, pluginSkills.name],
          set: { description, instructions, files },
        });
    return null;
  }

  // A package of the person's with all it holds, to compare it with a newer version.
  async packageOf(userId: string, id: string) {
    const [row] = await this.db
      .select()
      .from(plugins)
      .where(and(eq(plugins.id, id), eq(plugins.userId, userId), eq(plugins.kind, 'github')));
    if (!row) return null;
    return { ...row, skills: await this.db.select().from(pluginSkills).where(eq(pluginSkills.pluginId, id)) };
  }

  // Takes a newer version of a package. It keeps its name, its assistants, and each skill that keeps its name.
  async updatePackage(
    userId: string,
    id: string,
    read: { commit: string; skills: SkillRows; servers: PackageServer[] },
    origin: Origin,
  ): Promise<PluginResult | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ id: plugins.id })
        .from(plugins)
        .where(and(eq(plugins.id, id), eq(plugins.userId, userId), eq(plugins.kind, 'github')))
        .for('update');
      if (!row) return null;
      const clash = await this.replaceSkills(tx, id, read.skills);
      if (clash) return { error: 'clash' as const, clash };
      await tx
        .update(plugins)
        .set({ commit: read.commit, servers: read.servers, origin, updatedAt: new Date() })
        .where(eq(plugins.id, id));
      return { plugin: (await this.one(userId, id, tx)) as PluginView };
    });
  }

  async remove(userId: string, id: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [found] = await tx
        .select({ id: plugins.id })
        .from(plugins)
        .where(and(eq(plugins.id, id), eq(plugins.userId, userId), ne(plugins.source, `managed:${id}`)))
        .for('update');
      if (!found) return false;
      await revokeEvents(tx, userId, id);
      await tx.delete(plugins).where(eq(plugins.id, id));
      return true;
    });
  }

  // Gives a plugin to an assistant of the same person, or takes it away. Under the assistant's row lock, so that two
  // plugins with a skill of the same name cannot both be given at once. Null: no such plugin or assistant.
  async assign(
    userId: string,
    pluginId: string,
    assistantId: string,
    selection: boolean | PluginAccountGrants,
    db: Reader = this.db,
    installation?: { image: string; skills: string[] },
  ): Promise<{ ok: true } | { error: 'clash'; clash: Clash } | null> {
    return db.transaction(async (tx) => {
      // Activation locks the installation before replacing its plugin rows.
      const [release] = installation
        ? await tx
            .select()
            .from(managedPlugins)
            .where(and(eq(managedPlugins.id, pluginId), eq(managedPlugins.owner, userId)))
            .for('share')
        : [];
      const [assistant] = await tx
        .select({ id: assistants.id })
        .from(assistants)
        .where(and(eq(assistants.id, assistantId), eq(assistants.userId, userId)))
        .for('update');
      const [plugin] = await tx
        .select({ id: plugins.id, kind: plugins.kind })
        .from(plugins)
        .where(and(eq(plugins.id, pluginId), eq(plugins.userId, userId)))
        .for('update');
      if (!assistant || !plugin) return null;
      if (!selection) {
        if (plugin.kind === 'server') await revokeEvents(tx, userId, pluginId, { assistantId });
        await tx
          .delete(assistantPlugins)
          .where(and(eq(assistantPlugins.assistantId, assistantId), eq(assistantPlugins.pluginId, pluginId)));
        return { ok: true as const };
      }
      let accounts = selection === true ? undefined : selection;
      if (installation && plugin.kind !== 'server') throw new ConflictException('plugins.checkAccess');
      if (plugin.kind === 'server') {
        const available = await tx
          .select({ id: pluginAccounts.id, installationOnly: pluginAccounts.installationOnly })
          .from(pluginAccounts)
          .where(eq(pluginAccounts.pluginId, pluginId));
        const internal = available.find((a) => a.installationOnly);
        if (internal) {
          if (!installation || !accounts?.[internal.id] || available.length !== 1)
            throw new ConflictException('plugins.checkAccess');
          if (!release || attached(release).image !== installation.image)
            throw new ConflictException('plugins.managedChanged');
          if (serving(release) !== installation.image || this.catalog.managedBlocked(installation.image)) {
            // An outage cannot prevent removal of access, or allow widening it.
            const [prior] = await tx
              .select({ skills: assistantPlugins.managedSkills, rules: grants.restrictions })
              .from(assistantPlugins)
              .innerJoin(
                grants,
                and(
                  eq(grants.pluginId, assistantPlugins.pluginId),
                  eq(grants.assistantId, assistantPlugins.assistantId),
                ),
              )
              .where(and(eq(grants.assistantId, assistantId), eq(grants.accountId, internal.id)));
            const rules = accounts[internal.id];
            if (
              !prior ||
              installation.skills.some((name) => !prior.skills.includes(name)) ||
              Object.entries(prior.rules).some(([id, rule]) => rules?.[id] !== rule && rules?.[id] !== 'block')
            )
              throw new ConflictException('plugins.managedChanged');
          }
          const { policy } = attached(release);
          const roles = policy.companion?.skills ?? {};
          if (
            policy.access !== 'installation' ||
            installation.skills.some((name) => !['optional', 'recommended'].includes(roles[name] ?? ''))
          )
            throw new ConflictException('plugins.checkAccess');
          const enabled = Object.keys(roles).filter(
            (name) => roles[name] === 'required' || installation.skills.includes(name),
          );
          const saved = await tx
            .select({ name: pluginSkills.name })
            .from(pluginSkills)
            .where(eq(pluginSkills.pluginId, pluginId));
          if (enabled.some((name) => !saved.some((s) => s.name === name)))
            throw new ConflictException('plugins.managedChanged');
          const clash = await this.clash(tx, assistantId, pluginId, enabled);
          if (clash) return { error: 'clash' as const, clash };
        } else if (installation) throw new ConflictException('plugins.checkAccess');
        if (!accounts) {
          const [existing] = await tx
            .select()
            .from(assistantPlugins)
            .where(and(eq(assistantPlugins.assistantId, assistantId), eq(assistantPlugins.pluginId, pluginId)));
          if (existing) return { ok: true as const };
          if (available.length !== 1 || !available[0]) throw new ConflictException('plugins.checkAccess');
          accounts = { [available[0].id]: {} };
        }
        const selected = Object.entries(accounts);
        if (!selected.length || selected.some(([id]) => !available.some((a) => a.id === id)))
          throw new ConflictException('plugins.checkAccess');
        const tools = await tx
          .select({ id: pluginTools.id })
          .from(pluginTools)
          .where(eq(pluginTools.pluginId, pluginId));
        if (selected.some(([, rules]) => Object.keys(rules).some((id) => !tools.some((t) => t.id === id))))
          throw new ConflictException('plugins.checkAccess');
        const managedSkills = installation?.skills ?? [];
        await tx
          .insert(assistantPlugins)
          .values({ assistantId, pluginId, managedSkills })
          .onConflictDoUpdate({
            target: [assistantPlugins.assistantId, assistantPlugins.pluginId],
            set: { managedSkills },
          });
        await revokeEvents(tx, userId, pluginId, { assistantId, keep: Object.keys(accounts) });
        await tx.delete(grants).where(and(eq(grants.assistantId, assistantId), eq(grants.pluginId, pluginId)));
        await tx
          .insert(grants)
          .values(selected.map(([accountId, restrictions]) => ({ assistantId, pluginId, accountId, restrictions })));
        return { ok: true as const };
      }
      if (accounts) return null;
      const names = await tx
        .select({ name: pluginSkills.name })
        .from(pluginSkills)
        .where(eq(pluginSkills.pluginId, pluginId));
      const clash = await this.clash(
        tx,
        assistantId,
        pluginId,
        names.map((row) => row.name),
      );
      if (clash) return { error: 'clash' as const, clash };
      await tx.insert(assistantPlugins).values({ assistantId, pluginId }).onConflictDoNothing();
      return { ok: true as const };
    });
  }

  async requiredSkills(userId: string, assistantId: string, pluginId: string) {
    const [row] = await this.db
      .select({ source: plugins.source, release: managedPlugins })
      .from(plugins)
      .innerJoin(
        assistantPlugins,
        and(eq(assistantPlugins.pluginId, plugins.id), eq(assistantPlugins.assistantId, assistantId)),
      )
      .leftJoin(managedPlugins, and(eq(managedPlugins.id, plugins.id), eq(managedPlugins.owner, userId)))
      .where(and(eq(plugins.id, pluginId), eq(plugins.userId, userId)));
    if (!row) return null;
    if (row.source !== `managed:${pluginId}`) return [];
    const release = row.release;
    if (release?.policy.access === 'linked') return [];
    const image = release && serving(release);
    if (!release || !image || this.catalog.managedBlocked(image)) return null;
    const policy = servingPolicy(release);
    if (!policy) return null;
    const names = Object.entries(policy.companion?.skills ?? {})
      .filter(([, role]) => role === 'required')
      .map(([name]) => name);
    if (!names.length) return [];
    const skills = await this.db
      .select({ id: pluginSkills.id, name: pluginSkills.name, instructions: pluginSkills.instructions })
      .from(pluginSkills)
      .where(and(eq(pluginSkills.pluginId, pluginId), inArray(pluginSkills.name, names)))
      .orderBy(asc(pluginSkills.name));
    return skills.length === names.length && skills.every((s) => s.instructions.trim()) ? skills : null;
  }

  // The skills an assistant uses, by name then id, as the instructions list them.
  async skillLines(assistantId: string, db: Pick<Db, 'select'> = this.db): Promise<SkillLine[]> {
    const rows = await db
      .select({
        id: pluginSkills.id,
        name: pluginSkills.name,
        description: pluginSkills.description,
        kind: plugins.kind,
        source: plugins.source,
        image: skillImage,
      })
      .from(pluginSkills)
      .innerJoin(plugins, eq(plugins.id, pluginSkills.pluginId))
      .innerJoin(assistantPlugins, eq(assistantPlugins.pluginId, pluginSkills.pluginId))
      .where(and(eq(assistantPlugins.assistantId, assistantId), enabledSkill))
      .orderBy(asc(pluginSkills.name), asc(pluginSkills.id));
    return rows.flatMap(({ kind, source, image, ...line }) =>
      this.blocked({ kind, source }) || (kind === 'server' && (!image || this.catalog.managedBlocked(image)))
        ? []
        : [line],
    );
  }

  // The skill of this name that an assistant uses, and whether the person wrote it as a plugin with that skill alone.
  async skillNamed(assistantId: string, name: string, db: Pick<Db, 'select'> = this.db) {
    const [row] = await db
      .select({
        pluginId: plugins.id,
        title: plugins.name,
        kind: plugins.kind,
        image: skillImage,
        name: pluginSkills.name,
        description: pluginSkills.description,
        instructions: pluginSkills.instructions,
        own: sql<boolean>`${plugins.kind} = 'own' and (select count(*) from plugin_skills other where other.plugin_id = ${plugins.id}) = 1`,
      })
      .from(pluginSkills)
      .innerJoin(plugins, eq(plugins.id, pluginSkills.pluginId))
      .innerJoin(assistantPlugins, eq(assistantPlugins.pluginId, plugins.id))
      .where(and(eq(assistantPlugins.assistantId, assistantId), eq(pluginSkills.name, name), enabledSkill))
      .limit(1);
    if (!row) return null;
    const { pluginId, own, kind, image, ...skill } = row;
    if (kind === 'server' && (!image || this.catalog.managedBlocked(image))) return null;
    return { pluginId, own, skill };
  }

  // One skill as an assistant loads it: only while the skill's plugin is the person's and the assistant uses it.
  async skillFor(userId: string, assistantId: string, skillId: string) {
    const [row] = await this.db
      .select({
        id: pluginSkills.id,
        commit: plugins.commit,
        image: skillImage,
        kind: plugins.kind,
        source: plugins.source,
        name: pluginSkills.name,
        instructions: pluginSkills.instructions,
        files: pluginSkills.files,
      })
      .from(pluginSkills)
      .innerJoin(plugins, eq(plugins.id, pluginSkills.pluginId))
      .innerJoin(
        assistantPlugins,
        and(eq(assistantPlugins.pluginId, plugins.id), eq(assistantPlugins.assistantId, assistantId)),
      )
      .where(and(eq(pluginSkills.id, skillId), eq(plugins.userId, userId), enabledSkill));
    if (!row || this.blocked(row) || (row.kind === 'server' && (!row.image || this.catalog.managedBlocked(row.image))))
      return null;
    // An assistant loads it now: the plugin's page shows when it was last used.
    await this.db.update(pluginSkills).set({ lastUsedAt: new Date() }).where(eq(pluginSkills.id, skillId));
    // The version of its files: a skill's files change only with a new commit.
    const { image, ...skill } = row;
    return { ...skill, version: `${row.id}@${image ?? row.commit ?? ''}` };
  }

  // A skill of another plugin of the assistant with one of these names.
  private async clash(tx: Tx, assistantId: string, pluginId: string, names: string[]): Promise<Clash | null> {
    if (names.length === 0) return null;
    const [row] = await tx
      .select({ skill: pluginSkills.name, plugin: plugins.name })
      .from(pluginSkills)
      .innerJoin(plugins, eq(plugins.id, pluginSkills.pluginId))
      .innerJoin(assistantPlugins, eq(assistantPlugins.pluginId, plugins.id))
      .where(
        and(
          eq(assistantPlugins.assistantId, assistantId),
          ne(plugins.id, pluginId),
          inArray(pluginSkills.name, names),
          enabledSkill,
        ),
      )
      .limit(1);
    return row ?? null;
  }
}
