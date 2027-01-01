import {
  AnswerNowSchema,
  ApprovalAnswerSchema,
  type ChatAbout,
  type ChatEvent,
  type ChatMatches,
  type ChatMessage,
  type ChatReset,
  type ChatUsage,
  type ChatView,
  CodeAnswerSchema,
  type CompactResult,
  FindMessagesSchema,
  QuestionAnswerSchema,
  type ReadMark,
  ReplyAttemptSchema,
  type ReplyCost,
  ReplyReferenceSchema,
  type ReplySpeech,
  ReplySpeechSchema,
  ResetMessagesSchema,
  type ResetPreview,
  SendMessageSchema,
  speakable,
} from '@app/contracts';
import { untranslated } from '@app/text';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  Sse,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Observable } from 'rxjs';
import { AiService } from '../ai/ai.service';
import { BadRequestException, NotFoundException } from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { ChatService } from './chat.service';
import { ChatCommands } from './commands';
import { ChatEvents, ChatSnapshot } from './events';

// A line that carries nothing keeps the stream open through proxies that close a quiet connection.
const PING_MS = 20_000;
// A stream ends after this long. The page connects again, which checks that the person is still signed in.
const STREAM_MS = 5 * 60_000;

const userId = (request: AuthedRequest) => request.user?.id ?? '';

// The signed-in person's chats with their assistants.
@Controller('api')
@UseGuards(SignedInGuard)
export class ChatController {
  constructor(
    @Inject(ChatService) private readonly chat: ChatService,
    @Inject(ChatCommands) private readonly commands: ChatCommands,
    @Inject(ChatEvents) private readonly chatEvents: ChatEvents,
    @Inject(AiService) private readonly ai: AiService,
  ) {}

  // `before`: the messages before this seq, for Show earlier messages.
  @Get('assistants/:id/chat')
  @UseInterceptors(ChatSnapshot)
  open(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('before') before?: string,
    @Query('spaceId', new ParseUUIDPipe({ optional: true })) spaceId?: string,
  ): Promise<ChatView> {
    const seq = before === undefined ? undefined : Number.parseInt(before, 10);
    if (seq !== undefined && !(seq > 0)) throw new BadRequestException(untranslated('before is a message’s seq'));
    return this.chat.open(userId(request), id, seq, spaceId);
  }

  @Post('chats/:id/messages')
  send(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<{ message: ChatMessage; reply: ChatMessage | null }> {
    const { text, files, replyTo, ideas } = parseBody(SendMessageSchema, body);
    return this.chat.send(userId(request), id, text, files, replyTo, undefined, ideas);
  }

  @Get('chats/:id/about')
  about(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<ChatAbout> {
    return this.commands.about(userId(request), id);
  }

  @Get('chats/:id/usage')
  usage(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<ChatUsage> {
    return this.commands.usage(userId(request), id);
  }

  @Get('chats/:id/messages/:messageId/cost')
  replyCost(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
  ): Promise<ReplyCost> {
    return this.commands.replyCost(userId(request), id, messageId);
  }

  @Post('chats/:id/compact')
  @HttpCode(200)
  compact(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<CompactResult> {
    return this.commands.compact(userId(request), id);
  }

  @Get('chats/:id/reset-messages')
  previewReset(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<ResetPreview> {
    return this.commands.previewReset(userId(request), id);
  }

  @Post('chats/:id/reset-messages')
  @HttpCode(200)
  reset(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ChatReset> {
    return this.commands.reset(userId(request), id, parseBody(ResetMessagesSchema, body));
  }

  // The search words stay out of the URL.
  @Post('chats/:id/find')
  @HttpCode(200)
  find(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ChatMatches> {
    return this.commands.find(userId(request), id, parseBody(FindMessagesSchema, body));
  }

  // The person saw this try of a reply. Answers with what they have seen in the chat, which never goes back.
  @Post('chats/:id/read')
  @HttpCode(200)
  read(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ReadMark> {
    const { messageId, attempt } = parseBody(ReplyReferenceSchema, body);
    return this.chat.read(userId(request), id, messageId, attempt);
  }

  // The person's answer on the card of a call that asks for approval: Allow once, or Deny. 404: not a request of theirs;
  // 409: answered already, or its reply no longer waits.
  @Post('approvals/:id')
  @HttpCode(204)
  async answer(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { decision } = parseBody(ApprovalAnswerSchema, body);
    await this.chat.answerApproval(userId(request), id, decision);
  }

  // The one-time code the person typed on the card that asks for it: typed into the site, and kept nowhere.
  @Post('approvals/:id/code')
  @HttpCode(204)
  async answerCode(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.chat.answerCode(userId(request), id, parseBody(CodeAnswerSchema, body).code);
  }

  // The person's answer to a server's question, on its card: the form or page done, declined or cancelled.
  @Post('approvals/:id/question')
  @HttpCode(204)
  async answerQuestion(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.chat.answerQuestion(userId(request), id, parseBody(QuestionAnswerSchema, body));
  }

  // `message` is null when that try of the reply was not being written any more.
  @Post('chats/:id/messages/:messageId/stop')
  @HttpCode(200)
  async stop(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Body() body: unknown,
  ): Promise<{ message: ChatMessage | null }> {
    const { attempt } = parseBody(ReplyAttemptSchema, body);
    return { message: await this.chat.stop(userId(request), id, messageId, attempt) };
  }

  // Answer now: the reply stops waiting for the assistants it asked.
  @Post('chats/:id/messages/:messageId/answer-now')
  @HttpCode(204)
  async answerNow(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Body() body: unknown,
  ): Promise<void> {
    const { attempt, callId } = parseBody(AnswerNowSchema, body);
    await this.chat.answerNow(userId(request), id, messageId, attempt, callId);
  }

  // Stop on the line of an ask that runs in the background (its id names it); 409 once it has ended.
  @Post('background-asks/:askId/stop')
  @HttpCode(204)
  async stopBackground(@Req() request: AuthedRequest, @Param('askId') askId: string): Promise<void> {
    if (askId.length > 300) throw new NotFoundException(untranslated('No such ask'));
    await this.chat.stopBackground(userId(request), askId);
  }

  // Stop on the line of a command that runs in the background; 409 once it has ended.
  @Post('computer-jobs/:jobId/stop')
  @HttpCode(204)
  async stopJob(@Req() request: AuthedRequest, @Param('jobId', ParseUUIDPipe) jobId: string): Promise<void> {
    await this.chat.stopJob(userId(request), jobId);
  }

  // Stop on the line of a video that is being made; 409 once it has ended.
  @Post('videos/:videoId/stop')
  @HttpCode(204)
  async stopVideo(@Req() request: AuthedRequest, @Param('videoId') videoId: string): Promise<void> {
    if (videoId.length > 300) throw new NotFoundException(untranslated('No such video'));
    await this.chat.stopVideo(userId(request), videoId);
  }

  // Keep going: the newest reply, stopped at its effort limit, goes on.
  @Post('chats/:id/messages/:messageId/continue')
  async keepGoing(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Body() body: unknown,
  ): Promise<{ reply: ChatMessage }> {
    const { attempt } = parseBody(ReplyAttemptSchema, body);
    return { reply: await this.chat.keepGoing(userId(request), id, messageId, attempt) };
  }

  // One piece of a reply read aloud, through the server's Read aloud voice, in the assistant's voice.
  @Post('chats/:id/messages/:messageId/speech')
  @HttpCode(200)
  async speech(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Body() body: unknown,
  ): Promise<ReplySpeech> {
    const { piece } = parseBody(ReplySpeechSchema, body);
    const person = userId(request);
    const reply = await this.chat.replyText(person, id, messageId);
    const spoken = await this.ai.readAloud(messageId, reply.assistantId, speakable(reply.text), piece, person);
    return { mimeType: spoken.mimeType, data: Buffer.from(spoken.audio).toString('base64'), pieces: spoken.pieces };
  }

  // A picture of the assistant's screen that a reply's screen tool took.
  @Get('screen-pictures/:id')
  async screenPicture(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() reply: FastifyReply,
  ) {
    const data = await this.chat.screenPicture(userId(request), id);
    return reply
      .header('content-type', 'image/png')
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, max-age=86400, immutable')
      .send(data);
  }

  @Post('chats/:id/messages/:messageId/retry')
  async retry(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Body() body: unknown,
  ): Promise<{ reply: ChatMessage }> {
    const { attempt } = parseBody(ReplyAttemptSchema, body);
    return { reply: await this.chat.retry(userId(request), id, messageId, attempt) };
  }

  // Everything that happens in the person's chats, for as long as a page listens.
  @Sse('events')
  events(
    @Req() request: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Observable<{ data: ChatEvent }> {
    const id = userId(request);
    const check = request.headers['chat-revision'] === '1';
    if (check) reply.header('chat-revision', 'ping');
    return new Observable((subscriber) => {
      const stop = this.chatEvents.subscribe(id, {
        next: (event) => subscriber.next({ data: event }),
        end: () => subscriber.complete(),
      });
      // The subscription must already be live when the revision is read, or an event could fall in the gap.
      if (check) {
        void this.chatEvents.revision(id).then((revision) => subscriber.next({ data: { type: 'ping', revision } }));
      }
      const ping = setInterval(() => subscriber.next({ data: { type: 'ping' } }), PING_MS);
      const end = setTimeout(() => subscriber.complete(), STREAM_MS);
      return () => {
        stop();
        clearInterval(ping);
        clearTimeout(end);
      };
    });
  }
}
