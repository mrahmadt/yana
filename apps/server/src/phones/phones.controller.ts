import {
  PhoneApprovalSchema,
  type PhoneApprovals,
  PhoneApprovalsSchema,
  type PhoneCaptured,
  PhoneCaptureSchema,
  type PhoneGlance,
  PhoneInputSchema,
  type PhoneNews,
  type PhoneRegistered,
  PhoneReplySchema,
  PhoneWidgetsSchema,
  type Place,
  type PlaceEventResult,
  PlaceEventSchema,
  type QuickNotes,
  QuickNotesSchema,
  type SignInAnswered,
  SignInAnswerSchema,
  type SignInAsk,
  SnoozeSchema,
} from '@app/contracts';
import { untranslated } from '@app/text';
import {
  Body,
  type CanActivate,
  Controller,
  Delete,
  type ExecutionContext,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ChatService } from '../chat/chat.service';
import { BadRequestException, NotFoundException, UnauthorizedException } from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { PlacesService } from '../places/places.service';
import { PlaceTriggers } from '../places/triggers';
import { ReminderSnooze } from '../routines/snooze';
import { VaultUnlocks } from '../vault/unlock.controller';
import { PhonesService } from './phones.service';
import { SignIns } from './sign-ins';

type PhoneRequest = AuthedRequest & { phone?: { id: string; userId: string; approves: boolean } };

// The app itself, by the secret it got at registration: its page may be closed.
@Injectable()
export class PhoneGuard implements CanActivate {
  constructor(@Inject(PhonesService) private readonly phones: PhonesService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<PhoneRequest>();
    const secret = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    request.phone = secret ? await this.phones.bySecret(secret) : undefined;
    if (!request.phone) throw new UnauthorizedException('phones.openAgain');
    return true;
  }
}

@Controller('api/phone')
export class PhoneController {
  constructor(
    @Inject(PhonesService) private readonly phones: PhonesService,
    @Inject(VaultUnlocks) private readonly sessions: VaultUnlocks,
    @Inject(PlacesService) private readonly places: PlacesService,
    @Inject(PlaceTriggers) private readonly triggers: PlaceTriggers,
    @Inject(SignIns) private readonly signIns: SignIns,
    @Inject(ChatService) private readonly chat: ChatService,
    @Inject(ReminderSnooze) private readonly snooze: ReminderSnooze,
  ) {}

  // The app's page, each time it opens.
  @Put()
  @UseGuards(SignedInGuard)
  async register(@Req() request: AuthedRequest, @Body() body: unknown): Promise<PhoneRegistered> {
    const input = parseBody(PhoneInputSchema, body);
    return this.phones.register(request.user?.id ?? '', await this.sessions.sessionId(request), input);
  }

  // Whether the person approves sign-ins on this phone; asked and changed on the app's page.
  @Get('approvals')
  @UseGuards(SignedInGuard)
  async approvals(@Req() request: AuthedRequest): Promise<PhoneApprovals> {
    return { on: await this.phones.approvesHere(await this.sessions.sessionId(request)) };
  }

  @Put('approvals')
  @UseGuards(SignedInGuard)
  async setApprovals(@Req() request: AuthedRequest, @Body() body: unknown): Promise<PhoneApprovals> {
    const input = parseBody(PhoneApprovalsSchema, body);
    if (input.on) {
      if (!request.user?.twoFactorEnabled) throw new BadRequestException('phones.twoStepFirst');
      await this.sessions.confirm(request, input.password);
    }
    if (!(await this.phones.setApproves(await this.sessions.sessionId(request), input.on)))
      throw new BadRequestException('phones.notConnected');
    return { on: input.on };
  }

  @Get('quick-notes')
  @UseGuards(SignedInGuard)
  quickNotes(@Req() request: AuthedRequest): Promise<QuickNotes> {
    return this.phones.quickNotes(request.user?.id ?? '');
  }

  @Put('quick-notes')
  @UseGuards(SignedInGuard)
  async setQuickNotes(@Req() request: AuthedRequest, @Body() body: unknown): Promise<QuickNotes> {
    const userId = request.user?.id ?? '';
    await this.phones.setQuickNotes(userId, parseBody(QuickNotesSchema, body).to);
    return this.phones.quickNotes(userId);
  }

  @Get('targets')
  @UseGuards(PhoneGuard)
  targets(@Req() request: PhoneRequest): Promise<QuickNotes> {
    return this.phones.quickNotes(request.phone?.userId ?? '');
  }

  // A sign-in that waits for the person's yes on this phone.
  @Get('sign-in')
  @UseGuards(PhoneGuard)
  signIn(@Req() { phone }: PhoneRequest): { ask: SignInAsk | null } {
    return { ask: phone?.approves ? this.signIns.askFor(phone.userId) : null };
  }

  @Post('sign-in/:id')
  @HttpCode(200)
  @UseGuards(PhoneGuard)
  answerSignIn(
    @Req() { phone }: PhoneRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): SignInAnswered {
    const { number } = parseBody(SignInAnswerSchema, body);
    return phone?.approves ? this.signIns.answer(phone.userId, id, number) : { result: 'ended' };
  }

  // The app goes to another server.
  @Delete()
  @HttpCode(204)
  @UseGuards(PhoneGuard)
  async remove(@Req() request: PhoneRequest): Promise<void> {
    if (request.phone) await this.phones.remove(request.phone.id);
  }

  @Get('news/:id')
  @UseGuards(PhoneGuard)
  async news(@Req() request: PhoneRequest, @Param('id', ParseUUIDPipe) id: string): Promise<PhoneNews> {
    const news = await this.phones.news(request.phone?.userId ?? '', id);
    if (!news) throw new NotFoundException(untranslated('This is no longer news'));
    const { chatId: _chat, assistantId: _assistant, createdAt: _created, ...words } = news;
    return words;
  }

  @Put('widgets')
  @HttpCode(204)
  @UseGuards(PhoneGuard)
  async widgets(@Req() request: PhoneRequest, @Body() body: unknown): Promise<void> {
    const { relayToken } = parseBody(PhoneWidgetsSchema, body);
    if (request.phone) await this.phones.setWidgets(request.phone.id, relayToken);
  }

  @Get('glance')
  @UseGuards(PhoneGuard)
  glance(@Req() request: PhoneRequest): Promise<PhoneGlance> {
    return this.phones.glance(request.phone?.userId ?? '');
  }

  // The person's answer on a notification, which also counts as having seen it. In a group it answers that reply.
  @Post('news/:id/reply')
  @HttpCode(204)
  @UseGuards(PhoneGuard)
  async reply(@Req() request: PhoneRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { text } = parseBody(PhoneReplySchema, body);
    const userId = request.phone?.userId ?? '';
    const { chatId, groupId, routine, attempt } = await this.phones.answered(userId, id);
    await this.chat.send(userId, chatId, text, [], groupId && !routine ? id : undefined);
    await this.chat.read(userId, chatId, id, attempt).catch(() => {});
  }

  @Post('capture')
  @HttpCode(200)
  @UseGuards(PhoneGuard)
  async capture(@Req() request: PhoneRequest, @Body() body: unknown): Promise<PhoneCaptured> {
    const { text, id, at, ...asked } = parseBody(PhoneCaptureSchema, body);
    const userId = request.phone?.userId ?? '';
    const { assistantId, name } = await this.phones.captureTarget(userId, asked);
    const { chatId } = await this.chat.open(userId, assistantId);
    if (id && (await this.phones.captured(userId, id))) return { name };
    // A phone's clock can be ahead.
    const spokenAt = new Date(Math.min(Date.now(), at ? Date.parse(at) : Date.now()));
    await this.chat.send(userId, chatId, text, [], undefined, { id, spokenAt });
    return { name };
  }

  @Post('news/:id/snooze')
  @HttpCode(204)
  @UseGuards(PhoneGuard)
  async snoozeReminder(@Req() request: PhoneRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { choice } = parseBody(SnoozeSchema, body);
    const userId = request.phone?.userId ?? '';
    const { chatId, attempt } = await this.phones.answered(userId, id);
    await this.snooze.set(userId, chatId, id, choice);
    await this.chat.read(userId, chatId, id, attempt).catch(() => {});
  }

  // Only the request that the notification showed, and only while it still waits as it was shown.
  @Post('news/:id/approval')
  @HttpCode(204)
  @UseGuards(PhoneGuard)
  async approve(@Req() request: PhoneRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { approval, decision } = parseBody(PhoneApprovalSchema, body);
    const userId = request.phone?.userId ?? '';
    if ((await this.phones.news(userId, id))?.approval !== approval) throw new NotFoundException('chat.requestGone');
    await this.chat.answerApproval(userId, approval, decision);
  }

  // The picture on an assistant's notification.
  @Get('assistants/:id/picture')
  @UseGuards(PhoneGuard)
  async picture(@Req() request: PhoneRequest, @Param('id', ParseUUIDPipe) id: string): Promise<StreamableFile> {
    const picture = await this.phones.picture(request.phone?.userId ?? '', id);
    if (!picture) throw new NotFoundException(untranslated('This assistant is not here'));
    return new StreamableFile(picture.bytes, { type: picture.type, length: picture.bytes.length });
  }

  // The places the phone watches. Of a person's phones only the one with the app opened last does: another one left at
  // home would arrive and leave on its own.
  @Get('places')
  @UseGuards(PhoneGuard)
  async watched(@Req() request: PhoneRequest): Promise<Place[]> {
    const { phone } = request;
    if (!phone || !(await this.phones.isNewest(phone))) return [];
    await this.phones.readsPlaces(phone.id);
    return this.places.list(phone.userId);
  }

  // The phone arrived at or left one of them.
  @Post('places/events')
  @HttpCode(200)
  @UseGuards(PhoneGuard)
  async report(@Req() request: PhoneRequest, @Body() body: unknown): Promise<PlaceEventResult> {
    const event = parseBody(PlaceEventSchema, body);
    const { phone } = request;
    if (!phone || !(await this.phones.isNewest(phone))) return { started: 0, late: 0, repeated: 0 };
    return this.triggers.report(phone.userId, event);
  }
}
