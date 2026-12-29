import { createHash, randomUUID } from 'node:crypto';
import {
  type ConfigurationFields,
  type ConfigurationScope,
  type ConfigurationValues,
  type ConfigurationView,
  validConfiguration,
} from '@app/contracts';
import { and, eq, isNull, or } from 'drizzle-orm';
import type { Db } from '../db';
import {
  assistantPluginAccounts as grants,
  managedPlugins as managed,
  pluginAccounts,
  pluginConfiguration as preferences,
} from '../db/schema';
import { BadRequestException, ConflictException, NotFoundException } from '../errors';
import { serving, servingPolicy } from './managed.service';

type Target = Pick<typeof preferences.$inferSelect, 'plugin' | 'installation' | 'assistant' | 'account' | 'image'>;
type Save = Pick<ConfigurationView, 'image' | 'version' | 'values'>;

function scopeOf({ plugin, assistant, account }: Target): ConfigurationScope {
  return plugin ? 'admin' : assistant ? 'assistant' : account ? 'account' : 'installation';
}

export function fieldsFor(fields: ConfigurationFields, scope: ConfigurationScope) {
  return Object.fromEntries(Object.entries(fields).filter(([, field]) => field.scope === scope));
}

export async function configurationView(
  db: Pick<Db, 'select' | 'insert' | 'update'>,
  target: Target,
  fields: ConfigurationFields,
  save?: Save,
): Promise<ConfigurationView> {
  const { image, plugin, installation, assistant, account } = target;
  const scope = scopeOf(target);
  const match = and(
    eq(preferences.image, image),
    plugin ? eq(preferences.plugin, plugin) : undefined,
    installation ? eq(preferences.installation, installation) : undefined,
    assistant ? eq(preferences.assistant, assistant) : isNull(preferences.assistant),
    account ? eq(preferences.account, account) : isNull(preferences.account),
  );
  if (save && image !== save.image) throw new ConflictException('plugins.managedChanged');
  const visible = fieldsFor(fields, scope);
  if (!Object.keys(visible).length) throw new NotFoundException('plugins.gone');
  if (save) {
    if (!validConfiguration(visible, scope, save.values)) throw new BadRequestException('validation.notValid');
    const update = { version: randomUUID(), values: save.values };
    const [saved] =
      save.version === null
        ? await db
            .insert(preferences)
            .values({ ...target, ...update })
            .onConflictDoNothing()
            .returning()
        : await db
            .update(preferences)
            .set(update)
            .where(and(match, eq(preferences.version, save.version)))
            .returning();
    if (!saved) throw new ConflictException('plugins.managedChanged');
    return { fields: visible, scope, image, ...update };
  }
  const [row] = await db.select().from(preferences).where(match);
  return { fields: visible, scope, image, values: row?.values ?? {}, version: row?.version ?? null };
}

// Read the serving policy, exact grant and all matching generations in one snapshot.
export async function configurationFor(
  db: Pick<Db, 'select'>,
  input: { installation: string; account: string; assistant: string; tool: string; image: string },
): Promise<{ version: string; values: ConfigurationValues } | null> {
  const { installation, account, assistant, image, tool } = input;
  const rows = await db
    .select({ release: managed, saved: preferences, installationOnly: pluginAccounts.installationOnly })
    .from(managed)
    .innerJoin(pluginAccounts, and(eq(pluginAccounts.id, account), eq(pluginAccounts.pluginId, managed.id)))
    .innerJoin(
      grants,
      and(eq(grants.pluginId, managed.id), eq(grants.assistantId, assistant), eq(grants.accountId, account)),
    )
    .leftJoin(
      preferences,
      and(
        eq(preferences.image, image),
        or(eq(preferences.plugin, managed.plugin), eq(preferences.installation, managed.id)),
        or(isNull(preferences.account), eq(preferences.account, account)),
        or(isNull(preferences.assistant), eq(preferences.assistant, assistant)),
      ),
    )
    .where(eq(managed.id, installation));
  const release = rows[0]?.release;
  if (!release || serving(release) !== image) return null;
  const policy = servingPolicy(release);
  if (rows[0]?.installationOnly !== (policy?.access === 'installation')) return null;
  const fields = Object.entries(policy?.configuration ?? {}).filter(([, field]) => field.tools.includes(tool));
  if (!fields.length) return null;
  const values: ConfigurationValues = {};
  const versions: string[] = [];
  for (const scope of ['admin', 'installation', 'account', 'assistant'] as const) {
    const relevant = fields.filter(([, field]) => field.scope === scope);
    if (!relevant.length) continue;
    const saved = rows.find(({ saved }) => saved && scopeOf(saved) === scope)?.saved;
    versions.push(`${scope}:${saved?.version ?? ''}`);
    const selected: ConfigurationValues = {};
    for (const [id, field] of relevant) {
      const value = saved?.values[id] ?? field.schema.default;
      if (value !== undefined) selected[id] = value;
    }
    if (!validConfiguration(Object.fromEntries(relevant), scope, selected)) return null;
    Object.assign(values, selected);
  }
  return { version: createHash('sha256').update(JSON.stringify(versions)).digest('hex'), values };
}
