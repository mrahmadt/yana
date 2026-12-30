import {
  AddConnectionSchema,
  AiDefaultsSchema,
  ChatGptFinishSchema,
  ConnectionSwitchSchema,
  ModelRefSchema,
  ModelSwitchSchema,
  ModelWindowSchema,
  ReplaceKeySchema,
  VoiceSampleSchema,
} from '@app/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { AdminGuard, type AuthedRequest } from '../guards';
import { parseBody } from '../http';
import { ManualRuns } from '../routines/run';
import { AiService } from './ai.service';

const AttemptSchema = z.object({ attemptId: z.string().min(1) });

@Controller('api/ai')
@UseGuards(AdminGuard)
export class AiController {
  private readonly logger = new Logger('AI settings');
  constructor(
    @Inject(AiService) private readonly ai: AiService,
    @Inject(ManualRuns) private readonly runs: ManualRuns,
  ) {}

  // A saved connection or default may end an outage: routine work that waits for the AI service tries again now.
  private async changed<T>(saved: Promise<T>): Promise<T> {
    const result = await saved;
    void this.runs.retryWaiting().catch(() => this.logger.warn('Could not retry waiting routine work'));
    return result;
  }

  @Get('providers')
  providers() {
    return this.ai.providers();
  }

  @Get('connections')
  connections() {
    return this.ai.all();
  }

  @Post('connections')
  add(@Body() body: unknown) {
    return this.changed(this.ai.add(parseBody(AddConnectionSchema, body)));
  }

  @Post('connections/:id/refresh')
  refresh(@Param('id', ParseUUIDPipe) id: string) {
    return this.changed(this.ai.refresh(id));
  }

  // A new API key for the same connection, so that every choice of its models stays.
  @Put('connections/:id/key')
  replaceKey(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.changed(this.ai.replaceKey(id, parseBody(ReplaceKeySchema, body).apiKey));
  }

  // The voices that a connection can read aloud with.
  @Get('connections/:id/voices')
  voices(@Param('id', ParseUUIDPipe) id: string) {
    return this.ai.voicesOf(id);
  }

  // Turns a whole connection on or off for everyone.
  @Put('connections/:id/enabled')
  switchConnection(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.changed(this.ai.switchConnection(id, parseBody(ConnectionSwitchSchema, body).enabled));
  }

  // Turns a chat model on or off for everyone.
  @Put('connections/:id/models')
  switchModel(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.ai.switchModel(id, parseBody(ModelSwitchSchema, body));
  }

  // The context window of a model of the admin's own server.
  @Put('connections/:id/window')
  window(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.ai.enterWindow(id, parseBody(ModelWindowSchema, body));
  }

  @Delete('connections/:id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.ai.remove(id);
  }

  @Post('test')
  test(@Body() body: unknown) {
    return this.ai.test(parseBody(ModelRefSchema, body));
  }

  @Get('defaults')
  defaults() {
    return this.ai.defaults();
  }

  // The sample as base64, which the browser plays from a data address.
  @Post('voice/sample')
  async voiceSample(@Req() request: AuthedRequest, @Body() body: unknown) {
    const { connectionId, voice } = parseBody(VoiceSampleSchema, body);
    const { audio, mimeType } = await this.ai.voiceSample(connectionId, voice, request.user?.id ?? '');
    return { mimeType, data: Buffer.from(audio).toString('base64') };
  }

  @Put('defaults')
  @HttpCode(204)
  async saveDefaults(@Body() body: unknown) {
    await this.changed(this.ai.saveDefaults(parseBody(AiDefaultsSchema, body)));
  }

  @Post('chatgpt/start')
  startChatGpt() {
    return this.ai.startChatGpt();
  }

  @Post('chatgpt/finish')
  finishChatGpt(@Body() body: unknown) {
    const { attemptId, pastedUrl } = parseBody(ChatGptFinishSchema, body);
    return this.changed(this.ai.finishChatGpt(attemptId, pastedUrl));
  }

  @Post('copilot/start')
  startCopilot() {
    return this.ai.startCopilot();
  }

  @Post('copilot/poll')
  async pollCopilot(@Body() body: unknown) {
    const result = await this.ai.pollCopilot(parseBody(AttemptSchema, body).attemptId);
    return result.status === 'approved' ? this.changed(Promise.resolve(result)) : result;
  }
}
