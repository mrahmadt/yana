import {
  type PhoneApprovals,
  PhoneApprovalsSchema,
  PhoneInputSchema,
  type PhoneNews,
  type PhoneRegistered,
  type Place,
  type PlaceEventResult,
  PlaceEventSchema,
  type SignInAnswered,
  SignInAnswerSchema,
  type SignInAsk,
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
import { BadRequestException, NotFoundException, UnauthorizedException } from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { PlacesService } from '../places/places.service';
import { PlaceTriggers } from '../places/triggers';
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
