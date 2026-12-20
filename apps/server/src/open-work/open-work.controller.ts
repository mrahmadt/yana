import { type OpenWorkItem, OpenWorkStatusSchema, type OpenWorkView } from '@app/contracts';
import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db';
import { assistants } from '../db/schema';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { RoutinesService } from '../routines/routines.service';
import { DB } from '../tokens';
import { itemView, OPEN_WORK_MAX, OpenWorkService } from './open-work.service';

const GONE = 'This item is no longer in open work';

// The open work of the signed-in person's own assistants, in every memory mode. Nobody else reaches it, the admin
// neither.
@Controller('api/assistants/:id/open-work')
@UseGuards(SignedInGuard)
export class OpenWorkController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(OpenWorkService) private readonly work: OpenWorkService,
    @Inject(RoutinesService) private readonly routines: RoutinesService,
  ) {}

  @Get()
  async read(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<OpenWorkView> {
    await this.own(request, id);
    const items = await this.work.list(id);
    const { timeZone, reminders } = await this.routines.itemReminders({
      userId: request.user?.id ?? '',
      assistantId: id,
    });
    return {
      items: items.map((row) => {
        const reminder = row.status === 'open' && reminders.get(row.id);
        return { ...itemView(row), ...(reminder && { reminder }) };
      }),
      max: OPEN_WORK_MAX,
      timeZone,
    };
  }

  // Tick done, or open again.
  @Patch(':itemId')
  async setStatus(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ): Promise<OpenWorkItem> {
    const { status } = parseBody(OpenWorkStatusSchema, body);
    await this.own(request, id);
    const result = await this.work.setStatus(id, itemId, status);
    if (!result) throw new NotFoundException(GONE);
    if ('error' in result) throw new ConflictException('Open work is full.');
    return itemView(result.item);
  }

  @Delete(':itemId')
  @HttpCode(204)
  async remove(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    await this.own(request, id);
    if (!(await this.work.remove(id, itemId))) throw new NotFoundException(GONE);
  }

  // Clear done: `DELETE ?status=done`.
  @Delete()
  async clear(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('status') status: string | undefined,
  ): Promise<{ removed: number }> {
    if (status !== 'done') throw new NotFoundException('Only done items can be cleared');
    await this.own(request, id);
    return { removed: await this.work.clearDone(id) };
  }

  private async own(request: AuthedRequest, id: string): Promise<void> {
    const [row] = await this.db
      .select({ id: assistants.id })
      .from(assistants)
      .where(and(eq(assistants.id, id), eq(assistants.userId, request.user?.id ?? '')));
    if (!row) throw new NotFoundException('This assistant no longer exists');
  }
}
