import type { ManagedPolicy } from '@app/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db';
import { pluginToolRules, pluginTools } from '../db/schema';

export async function clearKeyPermissions(tx: Pick<Db, 'select' | 'delete'>, id: string, names: string[]) {
  if (!names.length) return;
  const affected = tx
    .select({ id: pluginTools.id })
    .from(pluginTools)
    .where(and(eq(pluginTools.pluginId, id), inArray(pluginTools.name, names)));
  await tx
    .delete(pluginToolRules)
    .where(and(eq(pluginToolRules.rule, 'allow'), inArray(pluginToolRules.toolId, affected)));
}

export function sameCredentialBinding(a: ManagedPolicy, b: ManagedPolicy): boolean {
  if (a.access !== b.access) return false;
  const left = Object.entries(a.settings ?? {})[0];
  const right = Object.entries(b.settings ?? {})[0];
  if (!left || !right) return !left && !right;
  const [id, source] = left;
  const [nextId, target] = right;
  return (
    id === nextId &&
    source.scope === target.scope &&
    source.header === target.header &&
    source.header === a.headers?.[0].name &&
    target.header === b.headers?.[0].name &&
    source.tools.length === target.tools.length &&
    source.tools.every((tool) => target.tools.includes(tool))
  );
}
