import { type OwnPluginInput, PLUGINS_MAX, type PluginView } from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { assistantPlugins, assistants, pluginSkills, plugins } from '../db/schema';
import { DB } from '../tokens';
import type { SkillLine } from './skills';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Db | Tx;

export type Clash = { skill: string; plugin: string };
export type PluginResult = { plugin: PluginView } | { error: 'full' } | { error: 'clash'; clash: Clash };

// A person's plugins and the assistants that use them. Every call names the person, and reaches only their rows.
@Injectable()
export class PluginsService {
  constructor(@Inject(DB) private readonly db: Db) {}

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
    return rows.map((row) => ({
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
    }));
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
