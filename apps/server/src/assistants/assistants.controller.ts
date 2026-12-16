import { type AssistantDraft, AssistantDraftInputSchema } from '@app/contracts';
import {
  BadRequestException,
  Body,
  Controller,
  Inject,
  Post,
  Req,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import type { Db } from '../db';
import { assistants } from '../db/schema';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { DB } from '../tokens';
import { DRAFT_MAX_OUTPUT_TOKENS, draftPrompt, draftSystem, parseDraft } from './drafts';

@Controller('api/assistants')
@UseGuards(SignedInGuard)
export class AssistantsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AiService) private readonly ai: AiService,
  ) {}

  // Writing help: nothing is saved; the person keeps, edits or undoes the draft in the form. One more try when the
  // first answer holds no draft.
  @Post('draft')
  async draft(@Req() request: AuthedRequest, @Body() body: unknown): Promise<AssistantDraft> {
    const input = parseBody(AssistantDraftInputSchema, body);
    const others = await this.db
      .select({ name: assistants.name, about: assistants.about })
      .from(assistants)
      .where(eq(assistants.userId, request.user?.id ?? ''))
      .limit(20);
    const call = {
      system: draftSystem(input.mode),
      prompt: draftPrompt(input, others),
      maxOutputTokens: DRAFT_MAX_OUTPUT_TOKENS,
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const text = await this.ai.replyWithDefault(call, { kind: 'draft', userId: request.user?.id });
      if (text === null) throw new BadRequestException('Connect an AI and choose a default model first.');
      const draft = parseDraft(input.mode, text);
      if (draft) return draft;
    }
    throw new ServiceUnavailableException('The AI could not write a draft. Try again.');
  }
}
