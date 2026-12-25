import {
  PAYMENTS_SHOWN,
  type PayLimit,
  PayLimitSchema,
  type PayPeriod,
  type VaultPayment,
  type VaultPayments,
} from '@app/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Payment } from '../computers/client';
import type { Db } from '../db';
import { assistants, spaces, user, vaultPayLimits, vaultPayments } from '../db/schema';
import { NotFoundException } from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { SettingsStore } from '../settings/settings-store';
import { localMidnight } from '../settings/usage.service';
import { DB } from '../tokens';

type Tx = Pick<Db, 'select' | 'execute'>;
// Why a payment is refused: for the model, and the line in the chat.
export type PayRefusal = { error: string; line: string };
// What the browser tools need of a space's payments.
export type PayBook = {
  // Whether the limits refuse this payment, asked before the person is.
  refusal(payment: Payment): Promise<PayRefusal | null>;
  // Counts the payment just before its press, or says why it is refused. `key` names the call: it counts once.
  take(key: string, site: string, payment: Payment): Promise<PayRefusal | null>;
  // The press was certainly not done.
  putBack(key: string): Promise<void>;
};

const words = (thousandths: number, currency: string) =>
  `${(thousandths / 1000).toLocaleString('en-US', { minimumFractionDigits: thousandths % 1000 ? 2 : 0, maximumFractionDigits: 3 })} ${currency}`;

@Injectable()
export class VaultPaymentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
  ) {}

  private async zone(spaceId: string): Promise<string> {
    const [row] = await this.db
      .select({ space: spaces.timeZone, person: user.timeZone })
      .from(spaces)
      .innerJoin(user, eq(user.id, spaces.userId))
      .where(eq(spaces.id, spaceId));
    return row?.space ?? row?.person ?? (await this.settings.get()).timeZone;
  }

  // What the period's payments come to, without the call `key`, and the day the next one starts. Weeks start on Sunday.
  private async used(db: Tx, spaceId: string, limit: { currency: string; period: PayPeriod }, zone: string, key = '') {
    const today = sql`(now() at time zone ${zone})::date`;
    const start = {
      day: today,
      week: sql`(${today} - extract(dow from ${today})::int)`,
      month: sql`date_trunc('month', ${today})::date`,
    }[limit.period];
    const next = sql.raw(`interval '1 ${limit.period}'`);
    const { rows } = await db.execute<{ used: string; resets: string }>(sql`
      select coalesce((
        select sum(amount) from vault_payments
        where space_id = ${spaceId} and currency = ${limit.currency} and call_key <> ${key}
          and at >= ${localMidnight(zone, start)}
      ), 0)::text as used, to_char(${start} + ${next}, 'YYYY-MM-DD') as resets`);
    return { used: Number(rows[0]?.used ?? 0), resets: rows[0]?.resets ?? '' };
  }

  private async refused(db: Tx, spaceId: string, limit: PayLimit, payment: Payment, zone: string, key?: string) {
    const refuse = (why: string): PayRefusal => ({
      error: `The person’s spending limit refuses this payment: ${why}. Nothing was pressed or paid. Do not try to pay another way or split the purchase. Tell the person; they can change the limit on the Vault page.`,
      line: why,
    });
    const { total } = payment;
    if (!total) return refuse('no total could be read, and a spending limit is set');
    if (total.currency !== limit.currency)
      return refuse(`${total.shown} is not in ${limit.currency}, the currency of the spending limit`);
    const asked = words(total.thousandths, limit.currency);
    if (limit.each !== null && total.thousandths > limit.each)
      return refuse(`${asked} is over the limit of ${words(limit.each, limit.currency)} for one purchase`);
    if (limit.total !== null) {
      const { used } = await this.used(db, spaceId, limit, zone, key);
      if (used + total.thousandths > limit.total)
        return refuse(
          `${asked} is over what is left of the limit of ${words(limit.total, limit.currency)} a ${limit.period} (${words(Math.max(0, limit.total - used), limit.currency)} left)`,
        );
    }
    return null;
  }

  book(spaceId: string, assistantId: string): PayBook {
    return {
      refusal: async (payment) => {
        const [limit] = await this.db.select().from(vaultPayLimits).where(eq(vaultPayLimits.spaceId, spaceId));
        return limit ? this.refused(this.db, spaceId, limit, payment, await this.zone(spaceId)) : null;
      },
      take: async (key, site, payment) => {
        const zone = await this.zone(spaceId);
        return this.db.transaction(async (tx) => {
          // The limit's lock: two payments at once are counted one after the other.
          const [limit] = await tx
            .select()
            .from(vaultPayLimits)
            .where(eq(vaultPayLimits.spaceId, spaceId))
            .for('update');
          const refusal = limit && (await this.refused(tx, spaceId, limit, payment, zone, key));
          if (refusal) return refusal;
          await tx
            .insert(vaultPayments)
            .values({
              spaceId,
              assistantId,
              callKey: key,
              site,
              shown: payment.total?.shown ?? null,
              amount: payment.total?.thousandths ?? null,
              currency: payment.total?.currency ?? null,
            })
            .onConflictDoNothing();
          // Kept: what the list shows, and what a month's limit still counts.
          await tx.execute(sql`
            delete from vault_payments where space_id = ${spaceId} and at < now() - interval '32 days' and id not in (
              select id from vault_payments where space_id = ${spaceId} order by at desc, id desc limit ${PAYMENTS_SHOWN}
            )`);
          return null;
        });
      },
      putBack: async (key) => {
        await this.db
          .delete(vaultPayments)
          .where(and(eq(vaultPayments.spaceId, spaceId), eq(vaultPayments.callKey, key)));
      },
    };
  }

  async view(spaceId: string): Promise<VaultPayments> {
    const [[limit], rows, zone] = await Promise.all([
      this.db.select().from(vaultPayLimits).where(eq(vaultPayLimits.spaceId, spaceId)),
      this.db
        .select({
          id: vaultPayments.id,
          site: vaultPayments.site,
          assistant: assistants.name,
          shown: vaultPayments.shown,
          amount: vaultPayments.amount,
          currency: vaultPayments.currency,
          at: vaultPayments.at,
        })
        .from(vaultPayments)
        .leftJoin(assistants, eq(assistants.id, vaultPayments.assistantId))
        .where(eq(vaultPayments.spaceId, spaceId))
        .orderBy(desc(vaultPayments.at), desc(vaultPayments.id))
        .limit(PAYMENTS_SHOWN),
      this.zone(spaceId),
    ]);
    const payments: VaultPayment[] = rows.map((row) => ({ ...row, at: row.at.toISOString() }));
    if (!limit) return { limit: null, payments };
    const { currency, total, period, each } = limit;
    return {
      limit: { currency, total, period, each, ...(await this.used(this.db, spaceId, limit, zone)) },
      payments,
    };
  }
}

@Controller('api/spaces/:spaceId/payments')
@UseGuards(SignedInGuard)
export class VaultPaymentsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(VaultPaymentsService) private readonly payments: VaultPaymentsService,
  ) {}

  // The person's own space, or 404, as the vault's.
  private async owner(request: AuthedRequest, spaceId: string) {
    const [space] = await this.db
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(eq(spaces.id, spaceId), eq(spaces.userId, request.user?.id ?? '')));
    if (!space) throw new NotFoundException('spaces.gone');
  }

  @Get()
  async view(@Req() request: AuthedRequest, @Param('spaceId', ParseUUIDPipe) spaceId: string): Promise<VaultPayments> {
    await this.owner(request, spaceId);
    return this.payments.view(spaceId);
  }

  @Put('limit')
  async limit(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Body() body: unknown,
  ): Promise<VaultPayments> {
    await this.owner(request, spaceId);
    const limit = parseBody(PayLimitSchema, body);
    await this.db
      .insert(vaultPayLimits)
      .values({ spaceId, ...limit })
      .onConflictDoUpdate({ target: vaultPayLimits.spaceId, set: limit });
    return this.payments.view(spaceId);
  }

  @Delete('limit')
  @HttpCode(204)
  async noLimit(@Req() request: AuthedRequest, @Param('spaceId', ParseUUIDPipe) spaceId: string): Promise<void> {
    await this.owner(request, spaceId);
    await this.db.delete(vaultPayLimits).where(eq(vaultPayLimits.spaceId, spaceId));
  }

  // One that did not go through: off the list, and no longer counted.
  @Delete(':id')
  @HttpCode(204)
  async remove(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.owner(request, spaceId);
    await this.db.delete(vaultPayments).where(and(eq(vaultPayments.spaceId, spaceId), eq(vaultPayments.id, id)));
  }
}
