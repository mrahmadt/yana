import type { MemoryView } from '@app/contracts';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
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
import { FACT_MAX_CHARS, FactsService } from './facts';
import { charsOf, type MemoryMode, MemoryService, NOTES_MAX_CHARS } from './memory.service';

const SaveNotesSchema = z.object({
  notes: z.string().refine((notes) => charsOf(notes) <= NOTES_MAX_CHARS, `Use at most ${NOTES_MAX_CHARS} characters`),
  // The notes as the page read them.
  before: z.string(),
});

const AddFactSchema = z.object({
  content: z.string().trim().min(1, 'Write a fact').max(FACT_MAX_CHARS, `Use at most ${FACT_MAX_CHARS} characters`),
  kind: z.enum(['fact', 'preference']),
});

const NOT_HERE = 'This memory is not used on this server now.';

// The memory of the signed-in person's own assistants: Basic's notes or Advanced's facts, as the server uses. Nobody
// else reaches it, the admin neither. With memory Off it is hidden.
@Controller('api/assistants/:id/memory')
@UseGuards(SignedInGuard)
export class MemoryController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(MemoryService) private readonly memory: MemoryService,
    @Inject(FactsService) private readonly facts: FactsService,
  ) {}

  @Get()
  async read(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<MemoryView> {
    const { userId, mode } = await this.own(request, id);
    if (mode === 'basic') {
      const notes = await this.memory.notes(id);
      return { mode, notes, used: charsOf(notes), max: NOTES_MAX_CHARS };
    }
    if (mode === 'advanced') {
      await this.facts.convertNotes(id, userId);
      const facts = await this.facts.list(id);
      return { mode, facts: facts.map((fact) => ({ ...fact, updatedAt: fact.updatedAt.toISOString() })) };
    }
    throw new NotFoundException('Memory is Off on this server');
  }

  @Put()
  @HttpCode(204)
  async save(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { notes, before } = parseBody(SaveNotesSchema, body);
    const { userId, mode } = await this.own(request, id);
    if (mode !== 'basic') throw new BadRequestException(NOT_HERE);
    await this.memory.save(id, userId, notes.trim(), before);
  }

  @Post('facts')
  @HttpCode(204)
  async add(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(AddFactSchema, body);
    const { userId, mode } = await this.own(request, id);
    if (mode !== 'advanced') throw new BadRequestException(NOT_HERE);
    const result = await this.facts.save(id, userId, { ...input, source: 'person' });
    if ('error' in result)
      throw new BadRequestException(
        result.error === 'secret'
          ? 'This looks like a password or a code. Keep those out of memory.'
          : result.error === 'full'
            ? 'Memory is full. Delete facts that matter less first.'
            : 'Write a fact',
      );
  }

  @Delete('facts/:factId')
  @HttpCode(204)
  async remove(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('factId', ParseUUIDPipe) factId: string,
  ) {
    const { mode } = await this.own(request, id);
    if (mode !== 'advanced') throw new BadRequestException(NOT_HERE);
    if (!(await this.facts.forget(id, factId))) throw new NotFoundException('This fact no longer exists');
  }

  // The assistant is the person's own, and memory is not Off: with Off, the memory is kept but not shown.
  private async own(request: AuthedRequest, id: string): Promise<{ userId: string; mode: MemoryMode }> {
    const mode = await this.memory.mode();
    if (mode === 'off') throw new NotFoundException('Memory is Off on this server');
    const userId = request.user?.id ?? '';
    const [row] = await this.db
      .select({ id: assistants.id })
      .from(assistants)
      .where(and(eq(assistants.id, id), eq(assistants.userId, userId)));
    if (!row) throw new NotFoundException('This assistant no longer exists');
    return { userId, mode };
  }
}
