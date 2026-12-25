import type { DocumentType } from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { ChatEvents } from '../chat/events';
import type { Db } from '../db';
import { deliver } from '../routines/delivery';
import { runTransaction } from '../routines/run-transaction';
import { DB } from '../tokens';

// The days before an item's expiry when its reminder comes. A document takes longer to renew, and many countries want a
// passport that is valid for six more months.
export const REMIND_DAYS = 7;
const REMIND_BEFORE = sql`case
  when i.kind <> 'document' then make_interval(days => ${REMIND_DAYS}::int)
  when i.details->>'type' = 'passport' then interval '6 months'
  else interval '1 month' end`;

// Reminds the person, in the chat of the space's main assistant, of a vault item that expires soon (see
// REMIND_BEFORE) in the space's time zone: once for each expiry date, so a new date is reminded of again.
@Injectable()
export class VaultReminders {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ChatEvents) private readonly events: ChatEvents,
  ) {}

  async sweep(): Promise<void> {
    const due = await this.db.execute<{ id: string }>(sql`
      select i.id from vault_items i
      join spaces s on s.id = i.space_id
      cross join server_settings st
      where i.expires_on is not null and s.main_assistant_id is not null
        and i.reminded_for is distinct from i.expires_on
        and i.expires_on between (now() at time zone coalesce(s.time_zone, st.time_zone))::date
          and ((now() at time zone coalesce(s.time_zone, st.time_zone))::date + ${REMIND_BEFORE})::date`);
    for (const { id } of due.rows) {
      const delivered = await runTransaction(this.db, async (tx) => {
        // Taken here, so that two sweeps never remind of the same date twice.
        const taken = await tx.execute<{
          user_id: string;
          space_id: string;
          title: string;
          expires_on: string;
          assistant_id: string;
          document: DocumentType | null;
        }>(sql`
          update vault_items i set reminded_for = i.expires_on
          from spaces s
          where i.id = ${id} and s.id = i.space_id and s.main_assistant_id is not null
            and i.reminded_for is distinct from i.expires_on
          returning i.user_id, i.space_id, i.title, i.expires_on::text, s.main_assistant_id as assistant_id,
            case when i.kind = 'document' then i.details->>'type' end as document`);
        const row = taken.rows[0];
        if (!row) return null;
        const event = await deliver(tx, { userId: row.user_id, assistantId: row.assistant_id, groupId: null }, '', {
          kind: 'vault',
          spaceId: row.space_id,
          itemId: id,
          title: row.title,
          expires: row.expires_on,
          ...(row.document && { document: row.document }),
        });
        return { userId: row.user_id, event };
      });
      if (delivered) this.events.publish(delivered.userId, delivered.event);
    }
  }
}
