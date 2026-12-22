import { randomUUID } from 'node:crypto';
import { VAULT_LIMIT, type VaultItem } from '@app/contracts';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { and, count, eq, ne, notExists, or, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { spaces, vaultItemExclusions, vaultItems } from '../db/schema';
import type { SecretBox } from '../secret-box';
import { recordEvent } from './events';
import type { LoginDetails, Prepared, Row } from './kinds';
import { sealValue } from './seal';

// Adding an item to a vault, for its page and for an assistant that makes one.

// An item as it is sent: never its sealed value.
export const columns = {
  id: vaultItems.id,
  kind: vaultItems.kind,
  title: vaultItems.title,
  note: vaultItems.note,
  address: vaultItems.address,
  details: vaultItems.details,
  hint: vaultItems.hint,
  ask: vaultItems.ask,
  expiresOn: vaultItems.expiresOn,
  createdAt: vaultItems.createdAt,
  updatedAt: vaultItems.updatedAt,
};

// A card's billing contact must be a contact of the same vault.
export async function contactOf(tx: Pick<Db, 'select'>, spaceId: string, prepared: Prepared) {
  const contactId = (prepared.details as { contactId?: string | null }).contactId;
  if (!contactId) return;
  const [found] = await tx
    .select({ id: vaultItems.id })
    .from(vaultItems)
    .where(and(eq(vaultItems.id, contactId), eq(vaultItems.spaceId, spaceId), eq(vaultItems.kind, 'contact')));
  if (!found) throw new BadRequestException('contactId: Choose a contact of this vault.');
}

// A name commands get must be the only one of its vault: a command variable's, or an API key's given to commands.
// Checked under the space's lock.
export async function variableFree(tx: Pick<Db, 'select'>, spaceId: string, prepared: Prepared, id: string) {
  if (!prepared.variable) return;
  const field = prepared.details && 'sentAs' in prepared.details ? 'commandVar' : 'name';
  if (await variableTaken(tx, spaceId, prepared.variable, id))
    throw new BadRequestException(`${field}: This vault already gives commands a variable with this name.`);
}

export async function variableTaken(tx: Pick<Db, 'select'>, spaceId: string, variable: string, id: string) {
  await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for('update');
  const [taken] = await tx
    .select({ id: vaultItems.id })
    .from(vaultItems)
    .where(
      and(
        eq(vaultItems.spaceId, spaceId),
        ne(vaultItems.id, id),
        or(
          and(eq(vaultItems.kind, 'variable'), sql`${vaultItems.details}->>'name' = ${variable}`),
          and(eq(vaultItems.kind, 'apiKey'), sql`${vaultItems.details}->>'commandVar' = ${variable}`),
        ),
      ),
    )
    .limit(1);
  return Boolean(taken);
}

// `by`: the assistant that made it; the person when missing.
export async function addItem(
  db: Db,
  box: SecretBox,
  item: {
    userId: string;
    spaceId: string;
    kind: VaultItem['kind'];
    prepared: Prepared;
    expires?: string | null;
    by?: string;
  },
): Promise<Row> {
  const { userId, spaceId, kind, prepared } = item;
  const id = randomUUID();
  return db.transaction(async (tx) => {
    await contactOf(tx, spaceId, prepared);
    await variableFree(tx, spaceId, prepared, id);
    // Counted under the space's lock, so two adds at once cannot pass the limit.
    await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for('update');
    const [counted] = await tx.select({ n: count() }).from(vaultItems).where(eq(vaultItems.spaceId, spaceId));
    if ((counted?.n ?? 0) >= VAULT_LIMIT)
      throw new ConflictException(`This vault is full: ${VAULT_LIMIT} items. Remove an item first.`);
    const [added] = await tx
      .insert(vaultItems)
      .values({
        id,
        userId,
        spaceId,
        kind,
        title: prepared.title,
        note: prepared.note,
        address: prepared.address,
        details: prepared.details,
        sealed: sealValue(box, id, prepared.value(null) ?? ''),
        hint: prepared.hint,
        expiresOn: item.expires ?? null,
      })
      .returning(columns);
    if (!added) throw new Error('The item was not saved');
    await recordEvent(tx, id, 'added', item.by ?? null);
    return added;
  });
}

// An address's host as the person reads it.
export const shownHost = (address: string) => URL.parse(address)?.host.replace(/^www\./, '') ?? address;

// The login a vault already has for a site, with or without www., with this user name, if any.
export async function sameLogin(db: Pick<Db, 'select'>, spaceId: string, address: string, username: string) {
  const rows = await db
    .select({ id: vaultItems.id, title: vaultItems.title, address: vaultItems.address, details: vaultItems.details })
    .from(vaultItems)
    .where(
      and(
        eq(vaultItems.spaceId, spaceId),
        eq(vaultItems.kind, 'login'),
        sql`lower(${vaultItems.details}->>'username') = ${username.trim().toLowerCase()}`,
      ),
    );
  return rows.find((row) =>
    [row.address, ...(row.details as LoginDetails).more].some((site) => shownHost(site ?? '') === shownHost(address)),
  );
}

// Whether an assistant may use an item today: not kept from it, not expired.
export const usableBy = (db: Pick<Db, 'select'>, assistantId: string) =>
  and(
    // The day is the space's, as for the reminder of an expiry.
    sql`(${vaultItems.expiresOn} is null or ${vaultItems.expiresOn} >= (now() at time zone coalesce(
      (select time_zone from spaces where id = ${vaultItems.spaceId}),
      (select time_zone from server_settings limit 1)))::date)`,
    notExists(
      db
        .select({ id: vaultItemExclusions.itemId })
        .from(vaultItemExclusions)
        .where(and(eq(vaultItemExclusions.itemId, vaultItems.id), eq(vaultItemExclusions.assistantId, assistantId))),
    ),
  );
