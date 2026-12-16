import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { assistants } from '../db/schema';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { DB } from '../tokens';
import { charsOf, MemoryService, NOTES_MAX_CHARS } from './memory.service';

const SaveNotesSchema = z.object({
  notes: z.string().refine((notes) => charsOf(notes) <= NOTES_MAX_CHARS, `Use at most ${NOTES_MAX_CHARS} characters`),
  // The notes as the page read them.
  before: z.string(),
});

// The notes of the signed-in person's own assistants. Nobody else reaches them, the admin neither. With memory Off
// the notes are hidden.
@Controller('api/assistants/:id/memory')
@UseGuards(SignedInGuard)
export class MemoryController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(MemoryService) private readonly memory: MemoryService,
  ) {}

  @Get()
  async read(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    await this.own(request, id);
    const notes = await this.memory.notes(id);
    return { notes, used: charsOf(notes), max: NOTES_MAX_CHARS, mode: await this.memory.mode() };
  }

  @Put()
  @HttpCode(204)
  async save(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { notes, before } = parseBody(SaveNotesSchema, body);
    const userId = await this.own(request, id);
    await this.memory.save(id, userId, notes.trim(), before);
  }

  // The assistant is the person's own, and memory is not Off: with Off, the notes are kept but not shown.
  private async own(request: AuthedRequest, id: string): Promise<string> {
    if ((await this.memory.mode()) === 'off') throw new NotFoundException('Memory is Off on this server');
    const userId = request.user?.id ?? '';
    const [row] = await this.db
      .select({ id: assistants.id })
      .from(assistants)
      .where(and(eq(assistants.id, id), eq(assistants.userId, userId)));
    if (!row) throw new NotFoundException('This assistant no longer exists');
    return userId;
  }
}
