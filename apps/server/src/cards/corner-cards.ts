import { type CloseCard, type CornerCard, REPOSITORY_PUBLIC } from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, lte } from 'drizzle-orm';
import type { Db } from '../db';
import { chats, messages, user } from '../db/schema';
import type { SessionUser } from '../guards';
import { DB } from '../tokens';
import { UpdatesService } from '../updates/updates.service';

const DAY_MS = 24 * 60 * 60 * 1000;
// How long after the person's first message the card asks for support, and how long it stays away once it is closed.
const SUPPORT_AFTER_MS = 2 * DAY_MS;
const SUPPORT_AGAIN_MS = 30 * DAY_MS;

// Which card the corner of the app shows a person: one at most, a new version first.
@Injectable()
export class CornerCards {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(UpdatesService) private readonly updates: UpdatesService,
  ) {}

  async card(
    { id, role }: Pick<SessionUser, 'id' | 'role'>,
    repositoryPublic = REPOSITORY_PUBLIC,
  ): Promise<CornerCard | null> {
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
    if (!repositoryPublic || own.supported) return null;
    if (own.closedAt) {
      const again =
        own.closedVersion !== this.updates.installed && Date.now() - own.closedAt.getTime() >= SUPPORT_AGAIN_MS;
      return again ? { kind: 'support' } : null;
    }
    const [early] = await this.db
      .select({ id: messages.id })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(
        and(
          eq(chats.userId, id),
          eq(messages.role, 'user'),
          lte(messages.createdAt, new Date(Date.now() - SUPPORT_AFTER_MS)),
        ),
      )
      .limit(1);
    return early ? { kind: 'support' } : null;
  }

  async close(userId: string, card: CloseCard): Promise<void> {
    const values =
      card.kind === 'update'
        ? { updateCardClosed: card.version }
        : card.kind === 'support'
          ? { supportClosedAt: new Date(), supportClosedVersion: this.updates.installed }
          : { supported: true };
    await this.db.update(user).set(values).where(eq(user.id, userId));
  }
}
