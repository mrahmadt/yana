import { randomBytes } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { and, eq } from 'drizzle-orm';
import type { Db } from './db';
import { account, session, user, watchGrants } from './db/schema';

// Gives a person a new random password and signs them out everywhere, for someone who runs the server and cannot sign
// in. Their two-step sign-in stays on. Returns null when nobody has this email address.
export async function resetPassword(db: Db, email: string): Promise<string | null> {
  const password = randomBytes(12).toString('base64url');
  const hash = await hashPassword(password);
  return db.transaction(async (tx) => {
    const [person] = await tx.select({ id: user.id }).from(user).where(eq(user.email, email.trim().toLowerCase()));
    if (!person) return null;
    await tx
      .update(account)
      .set({ password: hash })
      .where(and(eq(account.userId, person.id), eq(account.providerId, 'credential')));
    await tx.delete(session).where(eq(session.userId, person.id));
    await tx.delete(watchGrants).where(eq(watchGrants.userId, person.id));
    return password;
  });
}
