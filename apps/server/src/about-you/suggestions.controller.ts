import { AboutYouAnswerSchema, type ChatMessage } from '@app/contracts';
import { Body, Controller, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { ChatService } from '../chat/chat.service';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { AboutYouSuggestions } from './suggestions';

@Controller('api')
@UseGuards(SignedInGuard)
export class AboutYouSuggestionsController {
  constructor(
    @Inject(AboutYouSuggestions) private readonly suggestions: AboutYouSuggestions,
    @Inject(ChatService) private readonly chat: ChatService,
  ) {}

  // Add (Change) or Dismiss on a card. The answer is the reply with the card as it is now, also sent to the person's
  // other pages.
  @Post('about-you-suggestions/:id')
  @HttpCode(200)
  async answer(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<{ message: ChatMessage }> {
    const { decision } = parseBody(AboutYouAnswerSchema, body);
    const userId = request.user?.id ?? '';
    const { replyId, chatId } = await this.suggestions.answer(userId, id, decision);
    return { message: await this.chat.republish(userId, chatId, replyId) };
  }
}
