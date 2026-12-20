import { VAULT_HISTORY, type VaultEvent } from '@app/contracts';
import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { vaultEvents } from '../db/schema';

type Tx = Pick<Db, 'insert' | 'execute'>;

// Records an event of an item and keeps only its newest ones.
export async function recordEvent(db: Tx, itemId: string, what: VaultEvent['what'], field: string | null = null) {
  await db.insert(vaultEvents).values({ itemId, what, field });
  await db.execute(sql`
    delete from vault_events where item_id = ${itemId} and id not in (
      select id from vault_events where item_id = ${itemId} order by at desc, id desc limit ${VAULT_HISTORY}
    )`);
}
