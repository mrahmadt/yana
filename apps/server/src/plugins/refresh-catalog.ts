import { setTimeout as sleep } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';
import { pluginCatalog, serverSettings } from '../db/schema';
import { parseCatalog } from './catalog';

// What tells the running server to download the plugin catalog now.
export const REFRESH_SIGNAL = 'SIGUSR2';
// A little longer than the server waits for Yana Cloud.
const WAIT_MS = 25_000;

// Asks the running server for a new copy of the plugin catalog and waits until it is saved. The server does the
// download, so that it uses the new copy at once. Gives the number of plugins, `off` when the admin turned the catalog
// off, or `failed` when no new copy came.
export async function refreshCatalog(
  db: Db,
  askServer: () => void,
  waitMs = WAIT_MS,
): Promise<{ plugins: number } | 'off' | 'failed'> {
  const [settings] = await db.select({ plugins: serverSettings.plugins }).from(serverSettings);
  if ((settings?.plugins as { off?: boolean } | null)?.off) return 'off';
  const saved = async () => (await db.select().from(pluginCatalog).where(eq(pluginCatalog.id, 1)))[0];
  const before = (await saved())?.fetchedAt.getTime();
  askServer();
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    await sleep(250);
    const row = await saved();
    if (row && row.fetchedAt.getTime() !== before) return { plugins: parseCatalog(row.data)?.plugins.length ?? 0 };
  }
  return 'failed';
}
