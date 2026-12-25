import { type ChatView, GroupCreateSchema, GroupEditSchema, type GroupView, type ReplyMark } from '@app/contracts';
import { untranslated } from '@app/text';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { assistants, chats, groupMembers, groups, messages, spaces } from '../db/schema';
import { BadRequestException, ConflictException, NotFoundException } from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { DB } from '../tokens';
import { ChatService } from './chat.service';
import { ChatEvents, ChatSnapshot } from './events';
import { lastMessages } from './last-message';

const userId = (request: AuthedRequest) => request.user?.id ?? '';

// The signed-in person's groups: several assistants of one space in one chat.
@Controller('api')
@UseGuards(SignedInGuard)
export class GroupsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ChatService) private readonly chat: ChatService,
    @Inject(ChatEvents) private readonly events: ChatEvents,
  ) {}

  @Get('spaces/:id/groups')
  list(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<GroupView[]> {
    return this.views(and(eq(groups.userId, userId(request)), eq(groups.spaceId, id)));
  }

  @Post('spaces/:id/groups')
  async create(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<GroupView> {
    const { name, purpose, assistantIds } = parseBody(GroupCreateSchema, body);
    const owner = userId(request);
    const [space] = await this.db
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(eq(spaces.id, id), eq(spaces.userId, owner)));
    if (!space) throw new NotFoundException('spaces.gone');
    await this.ofSpace(owner, id, assistantIds);
    const groupId = await this.db.transaction(async (tx) => {
      const [group] = await tx
        .insert(groups)
        .values({ userId: owner, spaceId: id, name, purpose: purpose ?? '' })
        .returning({ id: groups.id });
      if (!group) throw new Error('The group was not saved');
      await tx
        .insert(groupMembers)
        .values(assistantIds.map((assistantId, position) => ({ groupId: group.id, assistantId, position })));
      await tx.insert(chats).values({ userId: owner, groupId: group.id });
      return group.id;
    });
    this.events.publish(owner, { type: 'groups' });
    return this.one(owner, groupId);
  }

  // Its name, its purpose, its members: what the body has. The members are given whole, in their order; they change
  // only while no reply is being written (409), so that no turn is half one group and half another.
  @Patch('groups/:id')
  async edit(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<GroupView> {
    const { name, purpose, assistantIds } = parseBody(GroupEditSchema, body);
    const owner = userId(request);
    const before = await this.one(owner, id);
    if (assistantIds) await this.ofSpace(owner, before.spaceId, assistantIds);
    await this.db.transaction(async (tx) => {
      if (assistantIds) {
        await tx.execute(sql`select id from chats where id = ${before.chatId} for update`);
        const [writing] = await tx
          .select({ id: messages.id })
          .from(messages)
          .where(and(eq(messages.chatId, before.chatId), eq(messages.status, 'streaming')));
        if (writing) throw new ConflictException('groups.stillReplying');
        await tx.delete(groupMembers).where(eq(groupMembers.groupId, id));
        await tx
          .insert(groupMembers)
          .values(assistantIds.map((assistantId, position) => ({ groupId: id, assistantId, position })));
      }
      if (name !== undefined || purpose !== undefined)
        await tx
          .update(groups)
          .set({ ...(name !== undefined && { name }), ...(purpose !== undefined && { purpose }) })
          .where(and(eq(groups.id, id), eq(groups.userId, owner)));
    });
    const group = await this.one(owner, id);
    this.events.publish(owner, { type: 'groups' });
    return group;
  }

  // Its messages go with it. The assistants, their memory and their own chats stay.
  @Delete('groups/:id')
  @HttpCode(204)
  async remove(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    const owner = userId(request);
    const group = await this.one(owner, id);
    // A reply that is being written stops first.
    const [writing] = await this.db
      .select({ id: messages.id, attempt: messages.attempt })
      .from(messages)
      .where(and(eq(messages.chatId, group.chatId), eq(messages.status, 'streaming')));
    if (writing) await this.chat.stop(owner, group.chatId, writing.id, writing.attempt);
    // A routine's card that waits here asks no more.
    await this.chat.closeApprovalsOf({ chatId: group.chatId });
    await this.db.delete(groups).where(and(eq(groups.id, id), eq(groups.userId, owner)));
    this.events.publish(owner, { type: 'groups' });
  }

  // `before`: the messages before this seq, for Show earlier messages.
  @Get('groups/:id/chat')
  @UseInterceptors(ChatSnapshot)
  open(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('before') before?: string,
  ): Promise<ChatView> {
    const seq = before === undefined ? undefined : Number.parseInt(before, 10);
    if (seq !== undefined && !(seq > 0)) throw new BadRequestException(untranslated('before is a message’s seq'));
    return this.chat.openGroup(userId(request), id, seq);
  }

  // A group's members are the person's assistants of its space (400 otherwise).
  private async ofSpace(owner: string, spaceId: string, assistantIds: string[]): Promise<void> {
    const found = await this.db
      .select({ id: assistants.id })
      .from(assistants)
      .where(and(inArray(assistants.id, assistantIds), eq(assistants.userId, owner), eq(assistants.spaceId, spaceId)));
    if (found.length !== assistantIds.length) throw new BadRequestException('groups.assistantsOfSpace');
  }

  private async one(owner: string, id: string): Promise<GroupView> {
    const [group] = await this.views(and(eq(groups.id, id), eq(groups.userId, owner)));
    if (!group) throw new NotFoundException('groups.gone');
    return group;
  }

  // Groups with their chat and their members in the order chosen, oldest group first.
  private async views(where: SQL | undefined): Promise<GroupView[]> {
    const rows = await this.db
      .select({
        id: groups.id,
        spaceId: groups.spaceId,
        name: groups.name,
        purpose: groups.purpose,
        chatId: chats.id,
        readSeq: chats.readSeq,
        readAttempt: chats.readAttempt,
        routineSeq: chats.routineSeq,
        readRoutineSeq: chats.readRoutineSeq,
        deletedThrough: chats.deletedThrough,
      })
      .from(groups)
      .innerJoin(chats, eq(chats.groupId, groups.id))
      .where(where)
      .orderBy(asc(groups.createdAt), asc(groups.id));
    if (rows.length === 0) return [];
    const members = await this.db
      .select()
      .from(groupMembers)
      .where(
        inArray(
          groupMembers.groupId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(asc(groupMembers.position));
    // Each chat's newest reply.
    const newest = await this.db
      .selectDistinctOn([messages.chatId], {
        chatId: messages.chatId,
        id: messages.id,
        seq: messages.seq,
        attempt: messages.attempt,
        status: messages.status,
      })
      .from(messages)
      .where(
        and(
          inArray(
            messages.chatId,
            rows.map((row) => row.chatId),
          ),
          eq(messages.role, 'assistant'),
          isNull(messages.routine),
        ),
      )
      .orderBy(messages.chatId, desc(messages.seq));
    const last = await lastMessages(
      this.db,
      rows.map((row) => row.chatId),
    );
    return rows.map(({ readSeq, readAttempt, routineSeq, readRoutineSeq, deletedThrough, ...row }) => {
      const reply = newest.find((each) => each.chatId === row.chatId);
      return {
        ...row,
        members: members.filter((member) => member.groupId === row.id).map((member) => member.assistantId),
        newest: reply
          ? { id: reply.id, seq: reply.seq, attempt: reply.attempt, status: reply.status as ReplyMark['status'] }
          : null,
        ...(routineSeq > deletedThrough && { routineSeq }),
        read: { seq: readSeq, attempt: readAttempt, ...(readRoutineSeq && { routineSeq: readRoutineSeq }) },
        ...(last.has(row.chatId) && { last: last.get(row.chatId) }),
      };
    });
  }
}
