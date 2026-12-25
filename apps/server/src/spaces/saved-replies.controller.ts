import { defaultKite, ReplyReferenceSchema, type SavedReply, type SavedReplyMark, teamLabels } from '@app/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { and, asc, desc, eq, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { ChatSnapshot } from '../chat/events';
import type { Db } from '../db';
import { assistants, chats, groupMembers, groups, messages, savedReplies, spaces } from '../db/schema';
import { BadRequestException, ConflictException, NotFoundException } from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { DB } from '../tokens';
import { replyTitle, withoutNames } from './reply-title';

const mark = { id: savedReplies.id, messageId: savedReplies.messageId, assistantId: savedReplies.assistantId };
const mine = (userId: string, spaceId: string) =>
  and(eq(savedReplies.userId, userId), eq(savedReplies.spaceId, spaceId));

@Controller('api/spaces/:spaceId/saved-replies')
@UseGuards(SignedInGuard)
export class SavedRepliesController {
  constructor(@Inject(DB) private readonly db: Db) {}

  private async owner(request: AuthedRequest, spaceId: string) {
    const userId = request.user?.id ?? '';
    const [space] = await this.db
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(eq(spaces.id, spaceId), eq(spaces.userId, userId)));
    if (!space) throw new NotFoundException('spaces.gone');
    return userId;
  }

  @Get('marks')
  @UseInterceptors(ChatSnapshot)
  async marks(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
  ): Promise<SavedReplyMark[]> {
    const userId = await this.owner(request, spaceId);
    return this.db.select(mark).from(savedReplies).where(mine(userId, spaceId));
  }

  @Get()
  async list(@Req() request: AuthedRequest, @Param('spaceId', ParseUUIDPipe) spaceId: string): Promise<SavedReply[]> {
    const userId = await this.owner(request, spaceId);
    const rows = await this.db
      .select({
        ...mark,
        assistantName: savedReplies.assistantName,
        groupName: savedReplies.groupName,
        kite: savedReplies.kite,
        title: savedReplies.title,
        text: savedReplies.text,
        sources: savedReplies.sources,
        savedAt: savedReplies.savedAt,
      })
      .from(savedReplies)
      .where(mine(userId, spaceId))
      .orderBy(desc(savedReplies.savedAt));
    return rows.map((row) => ({
      ...row,
      sources: row.sources as SavedReply['sources'],
      savedAt: row.savedAt.toISOString(),
    }));
  }

  @Post()
  async save(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Body() body: unknown,
  ): Promise<SavedReplyMark> {
    const userId = await this.owner(request, spaceId);
    const { messageId, attempt } = parseBody(ReplyReferenceSchema, body);
    return this.db.transaction(async (tx) => {
      // Take the copy from the chat, never from the client. Keep the source in place until the copy is written.
      const [reply] = await tx
        .select({
          text: messages.text,
          sources: messages.sources,
          status: messages.status,
          routine: messages.routine,
          attempt: messages.attempt,
          chatId: messages.chatId,
          seq: messages.seq,
          assistantId: assistants.id,
          name: assistants.name,
          groupId: groups.id,
          groupName: groups.name,
          kite: assistants.kite,
        })
        .from(messages)
        .innerJoin(chats, eq(chats.id, messages.chatId))
        // A private chat's assistant; in a group, the one that wrote the reply.
        .innerJoin(assistants, eq(assistants.id, sql`coalesce(${chats.assistantId}, ${messages.assistantId})`))
        .leftJoin(groups, eq(groups.id, chats.groupId))
        .where(
          and(
            eq(messages.id, messageId),
            eq(messages.role, 'assistant'),
            eq(chats.userId, userId),
            eq(assistants.userId, userId),
            eq(assistants.spaceId, spaceId),
          ),
        )
        .for('share', { of: [messages, chats, assistants] });
      if (!reply) throw new NotFoundException('chat.replyGone');
      if (reply.attempt !== attempt) throw new ConflictException('savedReplies.changed');
      if (reply.status === 'streaming' || reply.status === 'failed' || !reply.text.trim())
        throw new BadRequestException('savedReplies.cannotSave');
      const [before] = reply.routine
        ? []
        : await tx
            .select({ role: messages.role, text: messages.text })
            .from(messages)
            .where(and(eq(messages.chatId, reply.chatId), lt(messages.seq, reply.seq), isNull(messages.routine)))
            .orderBy(desc(messages.seq))
            .limit(1);
      const question = before?.role === 'user' ? before.text : '';
      const members =
        reply.groupId && question
          ? await tx
              .select({ name: assistants.name })
              .from(groupMembers)
              .innerJoin(assistants, eq(assistants.id, groupMembers.assistantId))
              .where(eq(groupMembers.groupId, reply.groupId))
              .orderBy(asc(groupMembers.position))
          : [];
      const [saved] = await tx
        .insert(savedReplies)
        .values({
          userId,
          spaceId,
          messageId,
          assistantId: reply.assistantId,
          assistantName: reply.name,
          groupName: reply.groupName,
          kite: reply.kite ?? defaultKite(reply.assistantId),
          title: replyTitle(
            reply.text,
            reply.groupId ? withoutNames(question, teamLabels(members.map((member) => member.name))) : question,
          ),
          text: reply.text,
          sources: reply.sources,
        })
        .onConflictDoNothing()
        .returning(mark);
      if (saved) return saved;
      // A retry must not replace the original with a later version of the same answer.
      const [existing] = await tx
        .select(mark)
        .from(savedReplies)
        .where(and(mine(userId, spaceId), eq(savedReplies.messageId, messageId)));
      if (!existing) throw new NotFoundException('savedReplies.gone');
      return existing;
    });
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('confirm') confirm?: string,
  ) {
    const userId = request.user?.id ?? '';
    const target = and(mine(userId, spaceId), eq(savedReplies.id, id));
    // The assistant could have been deleted since the page loaded. Check again at the point of removal.
    const [removed] = await this.db
      .delete(savedReplies)
      .where(and(target, confirm === 'true' ? undefined : isNotNull(savedReplies.messageId)))
      .returning({ id: savedReplies.id });
    if (removed) return;
    const [copy] = await this.db.select(mark).from(savedReplies).where(target);
    if (!copy) throw new NotFoundException('savedReplies.gone');
    throw new ConflictException('savedReplies.originalGone');
  }
}
