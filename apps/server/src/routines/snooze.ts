import { type ChatMessage, type RoutineMessage, SnoozeSchema } from '@app/contracts';
import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, asc, eq, gt, lte, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { ChatEvents } from '../chat/events';
import { messageView } from '../chat/message-view';
import type { Db } from '../db';
import { chats, messages, openWork } from '../db/schema';
import { NotFoundException } from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { kindOf } from '../quiet-errors';
import { DB } from '../tokens';
import { dueInstant, localMinute } from './clock';
import { deliver } from './delivery';
import { RoutinesService } from './routines.service';

type Reminder = Extract<RoutineMessage, { kind: 'reminder' }>;
type Choice = z.output<typeof SnoozeSchema>['choice'];
const minutes: Record<Exclude<Choice, 'tomorrow'>, number> = { '10m': 10, '1h': 60, '3h': 180 };

// Tomorrow by the space's calendar, at 09:00 there, whatever the length of the day in between.
export function snoozeUntil(choice: Choice, now: Date, zone: string): Date {
  if (choice !== 'tomorrow') return new Date(now.getTime() + minutes[choice] * 60_000);
  const today = localMinute(now, zone).slice(0, 10);
  const next = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return dueInstant(next, '09:00', zone);
}

// Snooze belongs to a delivered reminder, not to its routine: the routine's schedule never changes.
@Injectable()
export class ReminderSnooze {
  private readonly logger = new Logger('Snooze');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ChatEvents) private readonly events: ChatEvents,
    @Inject(RoutinesService) private readonly routines: RoutinesService,
  ) {}

  // The chat first, then the message, as Send and reset lock them.
  async set(userId: string, chatId: string, messageId: string, choice: Choice | null): Promise<ChatMessage> {
    const { row, changed, assistantId } = await this.db.transaction(async (tx) => {
      const [chat] = await tx
        .select({ assistantId: chats.assistantId, deletedThrough: chats.deletedThrough })
        .from(chats)
        .where(and(eq(chats.id, chatId), eq(chats.userId, userId)))
        .for('update');
      // A reminder is in an assistant's own chat.
      const assistantId = chat?.assistantId;
      if (!chat || !assistantId) throw missing();
      const [message] = await tx
        .select()
        .from(messages)
        .where(
          and(
            eq(messages.id, messageId),
            eq(messages.chatId, chatId),
            eq(messages.role, 'assistant'),
            gt(messages.seq, chat.deletedThrough),
            sql`${messages.routine}->>'kind' = 'reminder'`,
          ),
        )
        .for('update');
      if (!message) throw missing();
      const routine = message.routine as Reminder;
      if (!choice && !message.snoozeAt) return { row: message, changed: false, assistantId };
      let until: Date | null = null;
      let zone = routine.snoozeZone;
      if (choice) {
        const clock = await this.routines.clock(tx, { userId, assistantId });
        until = snoozeUntil(choice, clock.now, clock.timeZone);
        zone = clock.timeZone;
      }
      const [saved] = await tx
        .update(messages)
        .set({
          snoozeAt: until,
          routine: {
            ...routine,
            snoozedUntil: until?.toISOString() ?? null,
            ...(zone && { snoozeZone: zone }),
            revision: (routine.revision ?? 0) + 1,
          },
        })
        .where(eq(messages.id, message.id))
        .returning();
      if (!saved) throw missing();
      return { row: saved, changed: true, assistantId };
    });
    const view = messageView(row);
    if (changed) this.events.publish(userId, { type: 'message', chatId, assistantId, message: view });
    return view;
  }

  // From the routine timer. Each due snooze sends one copy: the copy and the cleared original commit together.
  async sweep() {
    const due = await this.db
      .select({ id: messages.id, chatId: messages.chatId })
      .from(messages)
      .where(lte(messages.snoozeAt, sql`now()`))
      .orderBy(asc(messages.snoozeAt))
      .limit(100);
    for (const { id, chatId } of due) {
      try {
        await this.send(id, chatId);
      } catch (error) {
        this.logger.warn(`Could not send a snoozed reminder: ${kindOf(error)}`);
      }
    }
  }

  private async send(id: string, chatId: string) {
    const sent = await this.db.transaction(async (tx) => {
      const [found] = await tx
        .select({ userId: chats.userId, assistantId: chats.assistantId, deletedThrough: chats.deletedThrough })
        .from(chats)
        .where(eq(chats.id, chatId))
        .for('update', { skipLocked: true });
      if (!found?.assistantId) return;
      const chat = { ...found, assistantId: found.assistantId };
      const [message] = await tx
        .select()
        .from(messages)
        .where(and(eq(messages.id, id), lte(messages.snoozeAt, sql`now()`)))
        .for('update');
      if (!message?.snoozeAt) return;
      const routine = message.routine as Reminder;
      const [original] = await tx
        .update(messages)
        .set({ snoozeAt: null, routine: { ...routine, snoozedUntil: null, revision: (routine.revision ?? 0) + 1 } })
        .where(eq(messages.id, id))
        .returning();
      if (!original || message.seq <= chat.deletedThrough) return;
      // A reminder for an item of open work is not sent again once the item is done or deleted.
      if (routine.openWorkId) {
        const [item] = await tx
          .select({ id: openWork.id })
          .from(openWork)
          .where(and(eq(openWork.id, routine.openWorkId), eq(openWork.status, 'open')));
        if (!item) return { chat, original };
      }
      const copy = await deliver(tx, chat, message.text, {
        kind: 'reminder',
        dueAt: message.snoozeAt.toISOString(),
        // The zone of the space when it was snoozed, so the copy's due time reads as chosen.
        timeZone: routine.snoozeZone ?? routine.timeZone,
        snoozed: true,
        ...(routine.openWorkId && { openWorkId: routine.openWorkId }),
      });
      return { chat, original, copy };
    });
    if (!sent) return;
    const { chat, original, copy } = sent;
    this.events.publish(chat.userId, {
      type: 'message',
      chatId,
      assistantId: chat.assistantId,
      message: messageView(original),
    });
    if (copy) this.events.publish(chat.userId, copy);
  }
}

const missing = () => new NotFoundException('routines.reminderGone');

@Controller('api')
@UseGuards(SignedInGuard)
export class SnoozeController {
  constructor(@Inject(ReminderSnooze) private readonly snooze: ReminderSnooze) {}

  @Post('chats/:id/messages/:messageId/snooze')
  @HttpCode(200)
  async set(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Body() body: unknown,
  ): Promise<{ message: ChatMessage }> {
    const { choice } = parseBody(SnoozeSchema, body);
    return { message: await this.snooze.set(request.user?.id ?? '', id, messageId, choice) };
  }

  @Delete('chats/:id/messages/:messageId/snooze')
  async cancel(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
  ): Promise<{ message: ChatMessage }> {
    return { message: await this.snooze.set(request.user?.id ?? '', id, messageId, null) };
  }
}
