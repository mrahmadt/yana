import { FirstAssistantSchema, LaterSchema, SetupServerSchema } from '@app/contracts';
import { Body, Controller, Get, HttpCode, Inject, Post, Put, Req, UseGuards } from '@nestjs/common';
import { AiService } from '../ai/ai.service';
import { DRAFT_MAX_OUTPUT_TOKENS, draftPrompt, draftSystem, parseDraft } from '../assistants/drafts';
import { FirstIdeas } from '../assistants/first-ideas';
import { AdminGuard, type AuthedRequest, SetupTokenOrAdminGuard } from '../guards';
import { parseBody } from '../http';
import { SetupService } from './setup.service';

@Controller('api/setup')
export class SetupController {
  constructor(
    @Inject(SetupService) private readonly setup: SetupService,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(FirstIdeas) private readonly ideas: FirstIdeas,
  ) {}

  @Get('status')
  status() {
    return this.setup.status();
  }

  @Get('checks')
  @UseGuards(SetupTokenOrAdminGuard)
  checks() {
    return this.setup.checks();
  }

  @Get('progress')
  @UseGuards(AdminGuard)
  progress() {
    return this.setup.progress();
  }

  @Put('server')
  @UseGuards(AdminGuard)
  @HttpCode(204)
  async server(@Body() body: unknown) {
    await this.setup.saveServer(parseBody(SetupServerSchema, body));
  }

  @Post('later')
  @UseGuards(AdminGuard)
  @HttpCode(204)
  async later(@Body() body: unknown) {
    await this.setup.later(parseBody(LaterSchema, body).step);
  }

  @Get('assistant')
  @UseGuards(AdminGuard)
  async assistant(@Req() request: AuthedRequest) {
    return { assistant: await this.setup.firstAssistant(request.user?.id ?? '') };
  }

  // An answer without an About gets one from the AI when it can write one quickly, else its first sentence.
  @Put('assistant')
  @UseGuards(AdminGuard)
  @HttpCode(204)
  async saveAssistant(@Req() request: AuthedRequest, @Body() body: unknown) {
    const input = parseBody(FirstAssistantSchema, body);
    if (!input.about && input.instructions) input.about = await this.writeAbout(input.instructions, request.user?.id);
    const userId = request.user?.id ?? '';
    void this.ideas.prepare(userId, await this.setup.saveFirstAssistant(userId, input));
  }

  private async writeAbout(instructions: string, userId?: string): Promise<string> {
    try {
      const text = await this.ai.replyWithDefault(
        {
          system: draftSystem('about'),
          prompt: draftPrompt({ mode: 'about', goal: instructions }, []),
          maxOutputTokens: DRAFT_MAX_OUTPUT_TOKENS,
        },
        { kind: 'draft', userId },
      );
      const draft = text === null ? null : parseDraft('about', text);
      if (draft) return draft.about;
    } catch {}
    return (instructions.split(/(?<=[.!?])\s|\n/)[0] ?? '').slice(0, 1000);
  }

  @Post('finish')
  @UseGuards(AdminGuard)
  @HttpCode(204)
  async finish() {
    await this.setup.finish();
  }
}
