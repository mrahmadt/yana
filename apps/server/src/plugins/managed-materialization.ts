import { isDeepStrictEqual } from 'node:util';
import { PLUGINS_MAX, type SkillInput } from '@app/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db';
import {
  assistantPlugins,
  assistantPluginAccounts as grants,
  type managedPlugins,
  pluginAccounts,
  pluginServers,
  pluginSkills,
  plugins,
  pluginToolRules,
  pluginTools,
  routines,
} from '../db/schema';
import { revokeEvents } from '../routines/plugin-events';
import { sameCredentialBinding } from './managed-binding';
import { type ServerTool, slugFor } from './mcp';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const byName = (a: SkillInput, b: SkillInput) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

// Keep tool IDs (including assistant restrictions) stable. A changed operation
// cannot inherit an "always allow" decision for the old definition.
async function syncTools(tx: Tx, pluginId: string, tools: ServerTool[]) {
  const saved = await tx.select().from(pluginTools).where(eq(pluginTools.pluginId, pluginId));
  const gone = saved.filter((old) => !tools.some((tool) => tool.name === old.name)).map((old) => old.id);
  if (gone.length) {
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
  for (const old of saved) {
    const tool = tools.find((candidate) => candidate.name === old.name);
    if (!tool) continue;
    const same = old.hash === tool.hash && old.readOnly === tool.readOnly && old.callers === tool.callers;
    if (!same)
      await tx
        .delete(pluginToolRules)
        .where(and(eq(pluginToolRules.toolId, old.id), eq(pluginToolRules.rule, 'allow')));
    if (!same || tool.view !== old.view) await tx.update(pluginTools).set(tool).where(eq(pluginTools.id, old.id));
  }
  const added = tools.filter((tool) => !saved.some((old) => old.name === tool.name));
  if (added.length) await tx.insert(pluginTools).values(added.map((tool) => ({ ...tool, pluginId })));
}

// Called in the transaction that claims the running revision. The network
// request has already finished; no connection can see a half-updated plugin.
export async function materializeInstallation(
  tx: Tx,
  row: typeof managedPlugins.$inferSelect,
  name: string,
  discovery: { name: string; tools: ServerTool[] },
) {
  const { id, owner, policy, previousPolicy } = row;
  const source = `managed:${id}`;
  await tx.execute(sql`select 1 from "user" where id = ${owner} for no key update`);
  const owned = await tx
    .select({ id: plugins.id, slug: plugins.slug, source: plugins.source })
    .from(plugins)
    .where(eq(plugins.userId, owner));
  const existing = owned.find((plugin) => plugin.id === id);
  if (!existing) {
    if (owned.length >= PLUGINS_MAX) throw new Error('plugins.full');
    await tx.insert(plugins).values({
      id,
      userId: owner,
      kind: 'server',
      name,
      source,
      slug: slugFor(
        name,
        owned.map((plugin) => plugin.slug),
      ),
    });
    await tx.insert(pluginServers).values({ pluginId: id, address: source, serverName: name });
    await tx.insert(pluginAccounts).values({ pluginId: id, installationOnly: true });
  } else {
    if (existing.source !== source) throw new Error('plugins.managedChanged');
    // Assignment takes this same lock before reading the release and target.
    await tx.update(plugins).set({ updatedAt: new Date() }).where(eq(plugins.id, id));
  }

  const skills = (row.companionSkills ?? []).toSorted(byName);
  if (policy.companion && !skills.length) throw new Error('plugins.managedChanged');
  const saved = await tx
    .select({ name: pluginSkills.name, description: pluginSkills.description, instructions: pluginSkills.instructions })
    .from(pluginSkills)
    .where(eq(pluginSkills.pluginId, id));
  const before = (previousPolicy ?? policy).companion?.skills ?? {};
  const after = policy.companion?.skills ?? {};
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changed = [...names].filter(
    (name) =>
      before[name] !== after[name] ||
      saved.find((skill) => skill.name === name)?.instructions !==
        skills.find((skill) => skill.name === name)?.instructions,
  );
  if (existing && changed.length) {
    if (changed.some((name) => before[name] === 'required' || after[name] === 'required')) {
      await revokeEvents(tx, owner, id);
      await tx.delete(assistantPlugins).where(eq(assistantPlugins.pluginId, id));
    } else {
      await tx
        .update(assistantPlugins)
        .set({
          managedSkills: sql`${assistantPlugins.managedSkills} - ARRAY[${sql.join(
            changed.map((name) => sql`${name}`),
            sql`, `,
          )}]::text[]`,
        })
        .where(eq(assistantPlugins.pluginId, id));
    }
  }
  if (!isDeepStrictEqual(saved.sort(byName), skills)) {
    for (const old of saved) {
      const skill = skills.find((candidate) => candidate.name === old.name);
      const match = and(eq(pluginSkills.pluginId, id), eq(pluginSkills.name, old.name));
      if (!skill) await tx.delete(pluginSkills).where(match);
      else if (!isDeepStrictEqual(old, skill)) await tx.update(pluginSkills).set(skill).where(match);
    }
    const added = skills.filter((skill) => !saved.some((old) => old.name === skill.name));
    if (added.length) await tx.insert(pluginSkills).values(added.map((skill) => ({ ...skill, pluginId: id })));
  }
  await syncTools(tx, id, discovery.tools);
  // Only recurring reads with unchanged consent follow an upgrade. Never
  // rewrite a pending approval or a routine pinned to an older identity.
  if (row.previousImage && previousPolicy && sameCredentialBinding(previousPolicy, policy)) {
    const checks = await tx
      .select({ id: routines.id, check: routines.pluginCheck })
      .from(routines)
      .innerJoin(
        grants,
        and(
          eq(grants.assistantId, routines.assistantId),
          eq(grants.pluginId, id),
          sql`${grants.accountId}::text = ${routines.pluginCheck}->>'accountId'`,
        ),
      )
      .where(and(eq(routines.userId, owner), sql`${routines.pluginCheck}->>'pluginId' = ${id}`))
      .for('update', { of: routines });
    const keyed = Object.values(policy.settings ?? {})[0]?.tools;
    for (const { id: routineId, check } of checks) {
      if (!check || check.delivery || check.release?.image !== row.previousImage) continue;
      if (
        check.release.configuration ||
        Object.values(policy.configuration ?? {}).some((field) => field.tools.includes(check.tool))
      )
        continue;
      const tool = discovery.tools.find((t) => t.name === check.tool);
      if (!tool?.readOnly || tool.callers === 'views' || tool.hash !== check.hash) continue;
      if (check.release.credentialRevision !== (keyed?.includes(tool.name) ? row.credentialRevision : undefined))
        continue;
      await tx
        .update(routines)
        .set({ pluginCheck: { ...check, release: { ...check.release, image: row.image } } })
        .where(eq(routines.id, routineId));
    }
  }
  await tx.update(pluginServers).set({ serverName: discovery.name }).where(eq(pluginServers.pluginId, id));
}
