import { type OwnPluginInput, PLUGINS_MAX, type PluginView, type ToolRule } from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { assistantPlugins, assistants, pluginServers, pluginSkills, plugins, pluginTools } from '../db/schema';
import type { SecretBox } from '../secret-box';
import { DB, SECRET_BOX } from '../tokens';
import { type Headers, type ServerTool, slugFor } from './mcp';
import type { SkillLine } from './skills';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Db | Tx;

export type Clash = { skill: string; plugin: string };
export type PluginResult = { plugin: PluginView } | { error: 'full' } | { error: 'clash'; clash: Clash };

// A person's plugins and the assistants that use them. Every call names the person, and reaches only their rows.
@Injectable()
export class PluginsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
  ) {}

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
        files: sql<
          string[]
        >`coalesce((select array_agg(k order by k) from jsonb_object_keys(${pluginSkills.files}) k), '{}')`,
      })
      .from(pluginSkills)
      .where(inArray(pluginSkills.pluginId, ids))
      .orderBy(asc(pluginSkills.name));
    const uses = await db.select().from(assistantPlugins).where(inArray(assistantPlugins.pluginId, ids));
    const servers = await db.select().from(pluginServers).where(inArray(pluginServers.pluginId, ids));
    const tools = await db
      .select({
        id: pluginTools.id,
        pluginId: pluginTools.pluginId,
        name: pluginTools.name,
        description: pluginTools.description,
        readOnly: pluginTools.readOnly,
        leftOut: pluginTools.leftOut,
        rule: pluginTools.rule,
      })
      .from(pluginTools)
      .where(inArray(pluginTools.pluginId, ids))
      .orderBy(asc(pluginTools.name));
    return rows.map((row) => {
      const server = servers.find((each) => each.pluginId === row.id);
      return {
        ...this.view(row, skills, uses),
        ...(server && {
          server: {
            address: server.address,
            hasKey: server.headers !== null,
            serverName: server.serverName,
            lastError: server.lastError,
            lastErrorAt: server.lastErrorAt?.toISOString() ?? null,
          },
          tools: tools
            .filter((tool) => tool.pluginId === row.id)
            .map(({ id, name, description, readOnly, leftOut, rule }) => ({
              id,
              name,
              description,
              readOnly,
              leftOut,
              rule,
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
    }[],
    uses: { pluginId: string; assistantId: string }[],
  ): PluginView {
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      source: row.source,
      commit: row.commit,
      skills: skills
        .filter((skill) => skill.pluginId === row.id)
        .map(({ id, name, description, instructions, files }) => ({ id, name, description, instructions, files })),
      assistants: uses.filter((use) => use.pluginId === row.id).map((use) => use.assistantId),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  // A server plugin, with the tools read from it. Under the person's row lock, as `create`.
  async addServer(
    userId: string,
    input: { name: string; address: string; headers: Headers | null; tools: ServerTool[] },
  ): Promise<PluginResult> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from "user" where id = ${userId} for no key update`);
      const owned = await tx.select({ slug: plugins.slug }).from(plugins).where(eq(plugins.userId, userId));
      if (owned.length >= PLUGINS_MAX) return { error: 'full' as const };
      const slug = slugFor(
        input.name,
        owned.map((row) => row.slug),
      );
      const [row] = await tx
        .insert(plugins)
        .values({ userId, kind: 'server', name: input.name, source: input.address, slug })
        .returning();
      if (!row) throw new Error('The plugin was not saved');
      await tx.insert(pluginServers).values({
        pluginId: row.id,
        address: input.address,
        headers: input.headers ? this.box.sealJson(input.headers) : null,
        serverName: input.name,
      });
      if (input.tools.length > 0)
        await tx.insert(pluginTools).values(
          input.tools.map((tool) => ({
            pluginId: row.id,
            name: tool.name,
            description: tool.description,
            schema: tool.schema,
            readOnly: tool.readOnly,
            hash: tool.hash,
            leftOut: tool.leftOut,
          })),
        );
      return { plugin: (await this.one(userId, row.id, tx)) as PluginView };
    });
  }

  // The server tools an assistant may be offered, by plugin slug then tool name: only the usable ones, not blocked.
  async serverTools(assistantId: string, db: Pick<Db, 'select'> = this.db) {
    return db
      .select({
        id: pluginTools.id,
        pluginId: plugins.id,
        plugin: plugins.name,
        slug: plugins.slug,
        name: pluginTools.name,
        hash: pluginTools.hash,
        rule: pluginTools.rule,
        readOnly: pluginTools.readOnly,
      })
      .from(pluginTools)
      .innerJoin(plugins, eq(plugins.id, pluginTools.pluginId))
      .innerJoin(assistantPlugins, eq(assistantPlugins.pluginId, plugins.id))
      .where(
        and(
          eq(assistantPlugins.assistantId, assistantId),
          sql`${pluginTools.leftOut} is null`,
          ne(pluginTools.rule, 'block'),
        ),
      )
      .orderBy(asc(plugins.slug), asc(pluginTools.name));
  }

  // The saved description and schema of server tools, by id.
  async toolDefinitions(ids: string[], db: Pick<Db, 'select'> = this.db) {
    type Definition = { description: string; schema: Record<string, unknown>; hash: string };
    if (ids.length === 0) return new Map<string, Definition>();
    const rows = await db
      .select({
        id: pluginTools.id,
        description: pluginTools.description,
        schema: pluginTools.schema,
        hash: pluginTools.hash,
      })
      .from(pluginTools)
      .where(inArray(pluginTools.id, ids));
    return new Map<string, Definition>(
      rows.map((row) => [row.id, { description: row.description, schema: row.schema, hash: row.hash }]),
    );
  }

  // A server as a call reaches it: only while it is the person's and the assistant uses it. Null otherwise.
  async serverFor(userId: string, assistantId: string, pluginId: string) {
    const [row] = await this.db
      .select({ address: pluginServers.address, headers: pluginServers.headers })
      .from(pluginServers)
      .innerJoin(plugins, eq(plugins.id, pluginServers.pluginId))
      .innerJoin(
        assistantPlugins,
        and(eq(assistantPlugins.pluginId, plugins.id), eq(assistantPlugins.assistantId, assistantId)),
      )
      .where(and(eq(pluginServers.pluginId, pluginId), eq(plugins.userId, userId)));
    if (!row) return null;
    return { address: row.address, headers: row.headers ? this.box.openJson<Headers>(row.headers) : {} };
  }

  // The header values of the servers an assistant uses, to take out of what tools give the model.
  async serverSecrets(assistantId: string): Promise<string[]> {
    const rows = await this.db
      .select({ headers: pluginServers.headers })
      .from(pluginServers)
      .innerJoin(assistantPlugins, eq(assistantPlugins.pluginId, pluginServers.pluginId))
      .where(eq(assistantPlugins.assistantId, assistantId));
    return rows.flatMap((row) => {
      if (!row.headers) return [];
      try {
        return Object.values(this.box.openJson<Headers>(row.headers)).flatMap((value) => [
          value,
          ...(value.split(/\s+/).slice(1) as string[]),
        ]);
      } catch {
        return [];
      }
    });
  }

  // A server of the person's, to read again: its address and key header. Null when it is not theirs.
  async ownServer(userId: string, pluginId: string) {
    const [row] = await this.db
      .select({ address: pluginServers.address, headers: pluginServers.headers })
      .from(pluginServers)
      .innerJoin(plugins, eq(plugins.id, pluginServers.pluginId))
      .where(and(eq(pluginServers.pluginId, pluginId), eq(plugins.userId, userId)));
    if (!row) return null;
    return { address: row.address, headers: row.headers ? this.box.openJson<Headers>(row.headers) : {} };
  }

  // A server's saved tools, to compare with what it holds now.
  savedTools(pluginId: string) {
    return this.db
      .select({
        name: pluginTools.name,
        description: pluginTools.description,
        hash: pluginTools.hash,
        readOnly: pluginTools.readOnly,
      })
      .from(pluginTools)
      .where(eq(pluginTools.pluginId, pluginId));
  }

  // Saves a server's tools as they are now: new and changed ones ask again (their rule goes back to Ask), gone ones
  // are removed, the rest keep their rule. A reply that began before and is rebuilt finds a changed tool gone.
  async acceptTools(userId: string, pluginId: string, read: { name: string; tools: ServerTool[] }) {
    return this.db.transaction(async (tx) => {
      const [owned] = await tx
        .select({ id: plugins.id })
        .from(plugins)
        .where(and(eq(plugins.id, pluginId), eq(plugins.userId, userId)))
        .for('update');
      if (!owned) return null;
      const saved = await tx
        .select({ id: pluginTools.id, name: pluginTools.name, hash: pluginTools.hash, readOnly: pluginTools.readOnly })
        .from(pluginTools)
        .where(eq(pluginTools.pluginId, pluginId));
      const gone = saved.filter((tool) => !read.tools.some((each) => each.name === tool.name)).map((tool) => tool.id);
      if (gone.length > 0) await tx.delete(pluginTools).where(inArray(pluginTools.id, gone));
      for (const tool of read.tools) {
        const before = saved.find((each) => each.name === tool.name);
        if (before?.hash === tool.hash && before.readOnly === tool.readOnly) continue;
        const values = {
          description: tool.description,
          schema: tool.schema,
          readOnly: tool.readOnly,
          hash: tool.hash,
          leftOut: tool.leftOut,
          rule: 'ask' as const,
        };
        if (before) await tx.update(pluginTools).set(values).where(eq(pluginTools.id, before.id));
        else await tx.insert(pluginTools).values({ ...values, pluginId, name: tool.name });
      }
      await tx.update(pluginServers).set({ serverName: read.name }).where(eq(pluginServers.pluginId, pluginId));
      await tx.update(plugins).set({ updatedAt: new Date() }).where(eq(plugins.id, pluginId));
      return (await this.one(userId, pluginId, tx)) as PluginView;
    });
  }

  // Sets what a call of one of the person's server tools does. False when the tool is not theirs.
  async setRule(userId: string, pluginId: string, toolId: string, rule: ToolRule): Promise<boolean> {
    const changed = await this.db
      .update(pluginTools)
      .set({ rule })
      .where(
        and(
          eq(pluginTools.id, toolId),
          eq(pluginTools.pluginId, pluginId),
          sql`${pluginTools.pluginId} in (select id from ${plugins} where user_id = ${userId})`,
        ),
      )
      .returning({ id: pluginTools.id });
    return changed.length > 0;
  }

  // The last error a call to a server met, or null once a call worked again.
  async noteServer(pluginId: string, error: string | null): Promise<void> {
    await this.db
      .update(pluginServers)
      .set({ lastError: error, lastErrorAt: error ? new Date() : null })
      .where(
        and(eq(pluginServers.pluginId, pluginId), error ? undefined : sql`${pluginServers.lastError} is not null`),
      );
  }

  async one(userId: string, id: string, db: Reader = this.db): Promise<PluginView | null> {
    return (await this.list(userId, db, id))[0] ?? null;
  }

  // A plugin the person writes, or (`from`) one read from GitHub at a commit. Under the person's row lock, so that the
  // limit holds when two are added at once.
  async create(
    userId: string,
    input: { name: string; skills: (OwnPluginInput['skills'][number] & { files?: Record<string, string> })[] },
    from?: { source: string; commit: string },
  ): Promise<PluginResult> {
    return this.db.transaction(async (tx) => {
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
      await tx
        .insert(pluginSkills)
        .values(input.skills.map((skill) => ({ ...skill, files: skill.files ?? {}, pluginId: row.id })));
      return { plugin: (await this.one(userId, row.id, tx)) as PluginView };
    });
  }

  // Changes a plugin the person wrote. A skill keeps its id while it keeps its name. Refused when a new name is one
  // that another plugin of an assistant using this one already has. Null: no such plugin of the person's own.
  async update(userId: string, id: string, input: OwnPluginInput): Promise<PluginResult | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ id: plugins.id })
        .from(plugins)
        .where(and(eq(plugins.id, id), eq(plugins.userId, userId), eq(plugins.kind, 'own')))
        .for('update');
      if (!row) return null;
      const users = await tx
        .select({ id: assistantPlugins.assistantId })
        .from(assistantPlugins)
        .where(eq(assistantPlugins.pluginId, id));
      const names = input.skills.map((skill) => skill.name);
      for (const assistant of users) {
        const clash = await this.clash(tx, assistant.id, id, names);
        if (clash) return { error: 'clash' as const, clash };
      }
      await tx.delete(pluginSkills).where(and(eq(pluginSkills.pluginId, id), notInArray(pluginSkills.name, names)));
      for (const skill of input.skills)
        await tx
          .insert(pluginSkills)
          .values({ ...skill, pluginId: id })
          .onConflictDoUpdate({
            target: [pluginSkills.pluginId, pluginSkills.name],
            set: { description: skill.description, instructions: skill.instructions },
          });
      await tx.update(plugins).set({ name: input.name, updatedAt: new Date() }).where(eq(plugins.id, id));
      return { plugin: (await this.one(userId, id, tx)) as PluginView };
    });
  }

  async remove(userId: string, id: string): Promise<boolean> {
    const removed = await this.db
      .delete(plugins)
      .where(and(eq(plugins.id, id), eq(plugins.userId, userId)))
      .returning({ id: plugins.id });
    return removed.length > 0;
  }

  // Gives a plugin to an assistant of the same person, or takes it away. Under the assistant's row lock, so that two
  // plugins with a skill of the same name cannot both be given at once. Null: no such plugin or assistant.
  async assign(
    userId: string,
    pluginId: string,
    assistantId: string,
    on: boolean,
  ): Promise<{ ok: true } | { error: 'clash'; clash: Clash } | null> {
    return this.db.transaction(async (tx) => {
      const [assistant] = await tx
        .select({ id: assistants.id })
        .from(assistants)
        .where(and(eq(assistants.id, assistantId), eq(assistants.userId, userId)))
        .for('update');
      const [plugin] = await tx
        .select({ id: plugins.id })
        .from(plugins)
        .where(and(eq(plugins.id, pluginId), eq(plugins.userId, userId)));
      if (!assistant || !plugin) return null;
      if (!on) {
        await tx
          .delete(assistantPlugins)
          .where(and(eq(assistantPlugins.assistantId, assistantId), eq(assistantPlugins.pluginId, pluginId)));
        return { ok: true as const };
      }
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

  // The skills an assistant uses, by name then id, as the instructions list them.
  async skillLines(assistantId: string, db: Pick<Db, 'select'> = this.db): Promise<SkillLine[]> {
    return db
      .select({ id: pluginSkills.id, name: pluginSkills.name, description: pluginSkills.description })
      .from(pluginSkills)
      .innerJoin(assistantPlugins, eq(assistantPlugins.pluginId, pluginSkills.pluginId))
      .where(eq(assistantPlugins.assistantId, assistantId))
      .orderBy(asc(pluginSkills.name), asc(pluginSkills.id));
  }

  // One skill as an assistant loads it: only while the skill's plugin is the person's and the assistant uses it.
  async skillFor(userId: string, assistantId: string, skillId: string) {
    const [row] = await this.db
      .select({
        id: pluginSkills.id,
        commit: plugins.commit,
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
      .where(and(eq(pluginSkills.id, skillId), eq(plugins.userId, userId)));
    // The version of its files: a skill's files change only with a new commit, which comes as a new plugin.
    return row ? { ...row, version: `${row.id}@${row.commit ?? ''}` } : null;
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
        and(eq(assistantPlugins.assistantId, assistantId), ne(plugins.id, pluginId), inArray(pluginSkills.name, names)),
      )
      .limit(1);
    return row ?? null;
  }
}
