import { type CloseCard, type CornerCard, type FeatureTip, REPOSITORY_PUBLIC } from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, isNull, min } from 'drizzle-orm';
import type { Db } from '../db';
import { chats, messages, shownCards, user } from '../db/schema';
import type { SessionUser } from '../guards';
import { DB } from '../tokens';
import { UpdatesService } from '../updates/updates.service';
import { FeatureTips } from './feature-tips';

const DAY_MS = 24 * 60 * 60 * 1000;
// How long after the person's first message the card asks for support, and how long it stays away once it is closed.
const SUPPORT_AFTER_MS = 2 * DAY_MS;
const SUPPORT_AGAIN_MS = 30 * DAY_MS;

// Tips start two weeks after the person's first message. A tip stays for three days, unless the person closes it.
const TIPS_AFTER_MS = 14 * DAY_MS;
const TIP_STAYS_MS = 3 * DAY_MS;
// The quiet time between two cards, a new version apart.
const QUIET_MS = 14 * DAY_MS;

const since = (date: Date) => Date.now() - date.getTime();

// Which card the corner of the app shows a person: one at most. A new version first; then, never close together, the one
// that asks for support and the tips about features they do not use.
@Injectable()
export class CornerCards {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(UpdatesService) private readonly updates: UpdatesService,
    @Inject(FeatureTips) private readonly tips: FeatureTips,
  ) {}

  async card(
    person: Pick<SessionUser, 'id' | 'role'>,
    repositoryPublic = REPOSITORY_PUBLIC,
  ): Promise<CornerCard | null> {
    const { id, role } = person;
    const [own] = await this.db
      .select({
        updateClosed: user.updateCardClosed,
        closedAt: user.supportClosedAt,
        closedVersion: user.supportClosedVersion,
        supported: user.supported,
      })
      .from(user)
      .where(eq(user.id, id));
    if (!own) return null;
    // The security notice is on the page already, and leads to the same update.
    if (role === 'admin' && (await this.updates.notice(id))) return null;
    const ready = role === 'admin' ? await this.updates.ready() : null;
    if (ready && ready.version !== own.updateClosed) return { kind: 'update', ...ready };

    const [first] = await this.db
      .select({ at: min(messages.createdAt) })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(and(eq(chats.userId, id), eq(messages.role, 'user')));
    const using = first?.at ? since(first.at) : 0;
    const supportDue =
      repositoryPublic &&
      !own.supported &&
      (own.closedAt
        ? own.closedVersion !== this.updates.installed && since(own.closedAt) >= SUPPORT_AGAIN_MS
        : using >= SUPPORT_AFTER_MS);

    const shown = await this.db
      .select()
      .from(shownCards)
      .where(eq(shownCards.userId, id))
      .orderBy(desc(shownCards.shownAt));
    const last = shown[0];
    const supportOpen = last?.card === 'support' && !last.closedAt && supportDue;
    // `own.closedAt`: also of a card closed before Yana kept which ones it showed.
    const lastTimes = [last?.shownAt, last?.closedAt, own.closedAt].flatMap((date) => date ?? []);
    if (lastTimes.some((date) => since(date) < QUIET_MS)) {
      if (supportOpen) return { kind: 'support' };
      if (!last || last.card === 'support' || last.closedAt || since(last.shownAt) >= TIP_STAYS_MS) return null;
      return (await this.tips.helps(last.card, person)) ? { kind: 'tip', tip: last.card } : null;
    }

    if (supportDue && !supportOpen) return this.show(id, 'support');
    const tip = using >= TIPS_AFTER_MS ? await this.tips.next(person, new Set(shown.map(({ card }) => card))) : null;
    if (tip) return this.show(id, tip);
    // Nobody closed it, and there is nothing else to say.
    return supportOpen ? { kind: 'support' } : null;
  }

  async close(userId: string, card: CloseCard): Promise<void> {
    if (card.kind !== 'update')
      await this.db
        .update(shownCards)
        .set({ closedAt: new Date() })
        .where(
          and(
            eq(shownCards.userId, userId),
            eq(shownCards.card, card.kind === 'tip' ? card.tip : 'support'),
            isNull(shownCards.closedAt),
          ),
        );
    if (card.kind === 'tip') return;
    const values =
      card.kind === 'update'
        ? { updateCardClosed: card.version }
        : card.kind === 'support'
          ? { supportClosedAt: new Date(), supportClosedVersion: this.updates.installed }
          : { supported: true };
    await this.db.update(user).set(values).where(eq(user.id, userId));
  }

  private async show(userId: string, card: FeatureTip | 'support'): Promise<CornerCard> {
    const now = { shownAt: new Date(), closedAt: null };
    await this.db
      .insert(shownCards)
      .values({ userId, card, ...now })
      .onConflictDoUpdate({ target: [shownCards.userId, shownCards.card], set: now });
    return card === 'support' ? { kind: 'support' } : { kind: 'tip', tip: card };
  }
}
