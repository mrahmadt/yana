import { type ModelCatalog, priceUsage } from '@app/ai';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { aiUsage, type UsageCost } from '../db/schema';

const BATCH = 500;

// Prices the calls whose price waits for the catalog: those made before Yana kept prices, and those made before the
// catalog was first read. Each call is priced once; a call priced meanwhile is left as it is. Gives how many it priced.
export async function priceWaitingUsage(db: Db, catalog: ModelCatalog): Promise<number> {
  const waiting = sql`${aiUsage.cost}->>'status' = 'pending'`;
  let after: string | null = null;
  let done = 0;
  for (;;) {
    const rows = await db
      .select({
        id: aiUsage.id,
        createdAt: aiUsage.createdAt,
        kind: aiUsage.kind,
        model: aiUsage.model,
        input: aiUsage.input,
        output: aiUsage.output,
        cacheRead: aiUsage.cacheRead,
        cacheWrite: aiUsage.cacheWrite,
        reasoning: aiUsage.reasoning,
        cost: aiUsage.cost,
      })
      .from(aiUsage)
      .where(and(waiting, after ? gt(aiUsage.id, after) : undefined))
      .orderBy(asc(aiUsage.id))
      .limit(BATCH);
    if (rows.length === 0) return done;
    for (const row of rows) {
      const before = row.cost as UsageCost;
      const price = before.provider
        ? priceUsage(catalog, {
            provider: before.provider,
            model: row.model,
            at: row.createdAt,
            embedding: row.kind === 'embed',
            picture: row.kind === 'image',
            video: row.kind === 'video',
            usage: row,
          })
        : ({ status: 'no-price', usd: null } as const);
      const cost: UsageCost = {
        ...before,
        status: price.status === 'no-catalog' ? 'pending' : price.status,
        usd: price.usd,
      };
      await db
        .update(aiUsage)
        .set({ cost })
        .where(and(eq(aiUsage.id, row.id), waiting));
      done += 1;
    }
    after = rows.at(-1)?.id ?? null;
  }
}
