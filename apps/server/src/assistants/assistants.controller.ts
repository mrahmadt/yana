import {
  type AssistantDraft,
  AssistantDraftInputSchema,
  type FirstIdea,
  PluginIgnoreSchema,
  PluginSuggestionAnswerSchema,
  type PluginSuggestionStates,
  type RoutineIdea,
  SkillRemovalAnswerSchema,
  SkillSuggestionAnswerSchema,
  type SkillSuggestionStates,
} from '@app/contracts';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import { ChatService } from '../chat/chat.service';
import type { Db } from '../db';
import { assistants } from '../db/schema';
import { BadRequestException, ServiceUnavailableException } from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { AssistantReviews } from '../plugins/review';
import { SkillSuggestions } from '../plugins/skill-suggestions';
import { PluginSuggestions } from '../plugins/suggestions';
import { noteError } from '../quiet-errors';
import { DB } from '../tokens';
import { DRAFT_MAX_OUTPUT_TOKENS, draftPrompt, draftSystem, parseDraft } from './drafts';
import { FirstIdeas } from './first-ideas';
import { RoutineIdeas } from './routine-ideas';

@Controller('api/assistants')
@UseGuards(SignedInGuard)
export class AssistantsController {
  private readonly logger = new Logger('Assistants');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(PluginSuggestions) private readonly suggestions: PluginSuggestions,
    @Inject(SkillSuggestions) private readonly skills: SkillSuggestions,
    @Inject(AssistantReviews) private readonly reviews: AssistantReviews,
    @Inject(ChatService) private readonly chat: ChatService,
    @Inject(FirstIdeas) private readonly ideas: FirstIdeas,
    @Inject(RoutineIdeas) private readonly forRoutines: RoutineIdeas,
  ) {}

  // Writing help: nothing is saved; the person keeps, edits or undoes the draft in the form. One more try when the
  // first answer holds no draft.
  @Post('draft')
  async draft(@Req() request: AuthedRequest, @Body() body: unknown): Promise<AssistantDraft> {
    const input = parseBody(AssistantDraftInputSchema, body);
    const userId = request.user?.id ?? '';
    const alone = input.mode === 'plugins';
    const offered = alone || input.suggest ? await this.suggestions.offered(userId, input.assistantId) : [];
    if (alone && offered.length === 0)
      return { instructions: '', ideas: [], questions: [], tips: [], about: '', plugins: [] };
    const others = alone
      ? []
      : await this.db
          .select({ name: assistants.name, about: assistants.about })
          .from(assistants)
          .where(eq(assistants.userId, userId))
          .limit(20);
    const call = {
      system: draftSystem(input.mode, offered.length > 0),
      prompt: draftPrompt(input, others, offered),
      maxOutputTokens: DRAFT_MAX_OUTPUT_TOKENS,
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const text = await this.ai.replyWithDefault(call, { kind: 'draft', userId: request.user?.id });
      if (text === null) throw new BadRequestException('assistants.connectAiFirst');
      const draft = parseDraft(input.mode, text, offered);
      if (draft) return draft;
    }
    throw new ServiceUnavailableException('assistants.draftFailed');
  }

  // Ideas for a first message, for its empty chat. Made now when there are none yet.
  @Get(':id/first-ideas')
  firstIdeas(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<FirstIdea[]> {
    return this.ideas.of(request.user?.id ?? '', id);
  }

  // Ideas for a routine, for its empty Routines page and Add routine. Made now when there are none yet.
  @Get(':id/routine-ideas')
  routineIdeas(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<RoutineIdea[]> {
    return this.forRoutines.of(request.user?.id ?? '', id);
  }

  // How the cards for plugins in its chat stand.
  @Get(':id/plugin-suggestions')
  states(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<PluginSuggestionStates> {
    return this.suggestions.states(request.user?.id ?? '', id);
  }

  // Enable (once the plugin was given) or Ignore on a card.
  @Post('plugin-suggestions/:id')
  @HttpCode(204)
  async answer(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const userId = request.user?.id ?? '';
    const enabled = await this.suggestions.answer(userId, id, parseBody(PluginSuggestionAnswerSchema, body).decision);
    // The assistant goes on with what was asked. The answer holds also when that cannot start.
    if (enabled)
      await this.chat
        .pluginEnabled(userId, enabled.assistantId, enabled.replyId, id)
        .catch((error) => this.logger.warn(`No reply after Enable: ${noteError('plugins', error)}`));
  }

  // The same for the skills it wrote: Save, as they are or as the person edited them, or Don't save.
  @Get(':id/skill-suggestions')
  skillStates(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<SkillSuggestionStates> {
    return this.skills.states(request.user?.id ?? '', id);
  }

  @Post('skill-suggestions/:id')
  @HttpCode(204)
  async answerSkill(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.skills.answer(request.user?.id ?? '', id, parseBody(SkillSuggestionAnswerSchema, body));
  }

  // Remove or Keep, on a skill that its assistant proposes to remove as it was not used for long.
  @Post('skill-removals/:messageId/:id')
  @HttpCode(204)
  async answerRemoval(
    @Req() request: AuthedRequest,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const { decision } = parseBody(SkillRemovalAnswerSchema, body);
    await this.reviews.answerRemoval(request.user?.id ?? '', messageId, id, decision);
  }

  // Ignore, on a plugin suggested after the instructions changed.
  @Post(':id/plugin-suggestions/ignore')
  @HttpCode(204)
  async ignore(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.suggestions.ignore(request.user?.id ?? '', id, parseBody(PluginIgnoreSchema, body).key);
  }
}
