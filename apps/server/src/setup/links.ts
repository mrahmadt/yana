import { createHash, randomBytes } from 'node:crypto';
import { count, gt } from 'drizzle-orm';
import type { Db } from '../db';
import { setupLinks, user } from '../db/schema';

const LINK_LIFETIME_MS = 3 * 24 * 60 * 60 * 1000;

const digest = (token: string) => createHash('sha256').update(token).digest('hex');

export async function hasUsers(db: Db): Promise<boolean> {
  const [row] = await db.select({ n: count() }).from(user);
  return (row?.n ?? 0) > 0;
}

// A new one-time link for creating the admin account. Earlier links stop working. Returns null once an account
// exists, because setup can no longer be claimed.
export async function createSetupLink(db: Db, publicUrl: string): Promise<string | null> {
  if (await hasUsers(db)) return null;
  const token = randomBytes(32).toString('base64url');
  await db.transaction(async (tx) => {
    await tx.delete(setupLinks);
    await tx
      .insert(setupLinks)
      .values({ tokenHash: digest(token), expiresAt: new Date(Date.now() + LINK_LIFETIME_MS) });
  });
  const url = new URL('/setup', publicUrl);
  url.searchParams.set('token', token);
  return url.href;
}

export async function isSetupTokenValid(db: Db, token: string | null | undefined): Promise<boolean> {
  if (!token || token.length > 200) return false;
  const rows = await db
    .select({ tokenHash: setupLinks.tokenHash })
    .from(setupLinks)
    .where(gt(setupLinks.expiresAt, new Date()));
  return rows.some((row) => row.tokenHash === digest(token));
}

export async function consumeSetupLinks(db: Db): Promise<void> {
  await db.delete(setupLinks);
}
