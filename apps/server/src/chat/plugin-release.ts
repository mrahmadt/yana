import type { PluginToolRelease } from '@app/contracts';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { managedPlugins as managed, pluginAccounts } from '../db/schema';
import { serving } from '../plugins/managed.service';

export const changedKey = (prior?: PluginToolRelease, current?: PluginToolRelease) =>
  prior?.credentialRevision !== undefined &&
  current?.credentialRevision !== undefined &&
  prior.image === current.image &&
  prior.credentialRevision !== current.credentialRevision;

// Keep the installation fixed until the grant, approved check or its result is committed.
export async function releaseFailure(
  tx: Pick<Db, 'select'>,
  owner: string,
  accountId: string | null,
  release: PluginToolRelease,
): Promise<'tool_gone' | 'tool_identity' | null> {
  if (!accountId) return 'tool_gone';
  const [row] = await tx
    .select({
      state: managed.state,
      desired: managed.desired,
      image: managed.image,
      previousImage: managed.previousImage,
      credentialRevision: managed.credentialRevision,
      hasKey: sql<boolean>`${isNotNull(managed.credential)} and not ${managed.credentialRejected}`,
    })
    .from(managed)
    .innerJoin(pluginAccounts, eq(pluginAccounts.pluginId, managed.id))
    .where(and(eq(managed.owner, owner), eq(pluginAccounts.id, accountId), eq(pluginAccounts.installationOnly, true)))
    .for('update', { of: managed });
  if (!row || serving(row) !== release.image) return 'tool_gone';
  if (
    release.credentialRevision !== undefined &&
    (!row.hasKey || row.credentialRevision !== release.credentialRevision)
  )
    return 'tool_identity';
  return null;
}
