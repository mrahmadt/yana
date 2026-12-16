import {
  AddConnectionSchema,
  AiDefaultsSchema,
  ChatGptFinishSchema,
  ModelRefSchema,
  ModelWindowSchema,
  VoiceSampleSchema,
} from '@app/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { AdminGuard } from '../guards';
import { parseBody } from '../http';
import { AiService } from './ai.service';

const AttemptSchema = z.object({ attemptId: z.string().min(1) });

@Controller('api/ai')
@UseGuards(AdminGuard)
export class AiController {
  constructor(@Inject(AiService) private readonly ai: AiService) {}

  @Get('providers')
  providers() {
    return this.ai.providers();
  }

  @Get('connections')
  connections() {
    return this.ai.list();
  }

  @Post('connections')
  add(@Body() body: unknown) {
    return this.ai.add(parseBody(AddConnectionSchema, body));
  }

  @Post('connections/:id/refresh')
  refresh(@Param('id', ParseUUIDPipe) id: string) {
    return this.ai.refresh(id);
  }

  // The voices that a connection can read aloud with.
  @Get('connections/:id/voices')
  voices(@Param('id', ParseUUIDPipe) id: string) {
    return this.ai.voicesOf(id);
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
  async voiceSample(@Body() body: unknown) {
    const { connectionId, voice } = parseBody(VoiceSampleSchema, body);
    const { audio, mimeType } = await this.ai.voiceSample(connectionId, voice);
    return { mimeType, data: Buffer.from(audio).toString('base64') };
  }

  @Put('defaults')
  @HttpCode(204)
  async saveDefaults(@Body() body: unknown) {
    await this.ai.saveDefaults(parseBody(AiDefaultsSchema, body));
  }

  @Post('chatgpt/start')
  startChatGpt() {
    return this.ai.startChatGpt();
  }

  @Post('chatgpt/finish')
  finishChatGpt(@Body() body: unknown) {
    const { attemptId, pastedUrl } = parseBody(ChatGptFinishSchema, body);
    return this.ai.finishChatGpt(attemptId, pastedUrl);
  }

  @Post('copilot/start')
  startCopilot() {
    return this.ai.startCopilot();
  }

  @Post('copilot/poll')
  pollCopilot(@Body() body: unknown) {
    return this.ai.pollCopilot(parseBody(AttemptSchema, body).attemptId);
  }
}
