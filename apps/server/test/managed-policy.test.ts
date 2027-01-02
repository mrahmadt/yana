import { expect, it } from 'vitest';
import { createDb, migrateDb } from '../src/db';
import { managedPlugins, pluginAccounts, plugins, user } from '../src/db/schema';
import { startDatabase, stopDatabase } from './database';

it('defaults to linked access and permits only one credential-free installation target per plugin', async () => {
  const container = await startDatabase();
  const { db, pool } = createDb(container.getConnectionUri());
  try {
    await migrateDb(db);
    const [row] = await db.insert(managedPlugins).values({ owner: 'alice', plugin: 'pages', image: 'pin' }).returning();
    expect(row).toMatchObject({ policy: { access: 'linked' }, credentialRevision: 0, credentialRejected: false });
    await db.insert(user).values({ id: 'alice', name: 'Alice', email: 'alice@example.org' });
    const [plugin] = await db.insert(plugins).values({ userId: 'alice', kind: 'server', name: 'Pages' }).returning();
    if (!plugin) throw new Error('Missing plugin');
    const target = { pluginId: plugin.id, installationOnly: true };
    for (const credential of [{ headers: 'sealed' }, { signIn: 'sealed' }]) {
      await expect(db.insert(pluginAccounts).values({ ...target, ...credential })).rejects.toMatchObject({
        cause: { code: '23514' },
      });
    }
    await db.insert(pluginAccounts).values(target);
    await expect(db.insert(pluginAccounts).values({ ...target, label: 'another' })).rejects.toMatchObject({
      cause: { code: '23505' },
    });
  } finally {
    await stopDatabase(pool, container);
  }
}, 120000);
