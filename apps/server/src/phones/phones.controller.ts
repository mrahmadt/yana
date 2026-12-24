import {
  PhoneInputSchema,
  type PhoneNews,
  type PhoneRegistered,
  type Place,
  type PlaceEventResult,
  PlaceEventSchema,
} from '@app/contracts';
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
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  StreamableFile,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { PlacesService } from '../places/places.service';
import { PlaceTriggers } from '../places/triggers';
import { VaultUnlocks } from '../vault/unlock.controller';
import { PhonesService } from './phones.service';

type PhoneRequest = AuthedRequest & { phone?: { id: string; userId: string } };

// The app itself, by the secret it got at registration: its page may be closed.
@Injectable()
export class PhoneGuard implements CanActivate {
  constructor(@Inject(PhonesService) private readonly phones: PhonesService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<PhoneRequest>();
    const secret = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    request.phone = secret ? await this.phones.bySecret(secret) : undefined;
    if (!request.phone) throw new UnauthorizedException('Open Yana on this phone to sign in again');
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
  ) {}

  // The app's page, each time it opens.
  @Put()
  @UseGuards(SignedInGuard)
  async register(@Req() request: AuthedRequest, @Body() body: unknown): Promise<PhoneRegistered> {
    const input = parseBody(PhoneInputSchema, body);
    return this.phones.register(request.user?.id ?? '', await this.sessions.sessionId(request), input);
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
    if (!news) throw new NotFoundException('This is no longer news');
    const { chatId: _chat, assistantId: _assistant, ...words } = news;
    return words;
  }

  // The picture on an assistant's notification.
  @Get('assistants/:id/picture')
  @UseGuards(PhoneGuard)
  async picture(@Req() request: PhoneRequest, @Param('id', ParseUUIDPipe) id: string): Promise<StreamableFile> {
    const picture = await this.phones.picture(request.phone?.userId ?? '', id);
    if (!picture) throw new NotFoundException('This assistant is not here');
    return new StreamableFile(picture.bytes, { type: picture.type, length: picture.bytes.length });
  }

  // The places the phone watches. Of a person's phones only the one with the app opened last does: another one left at
  // home would arrive and leave on its own.
  @Get('places')
  @UseGuards(PhoneGuard)
  async watched(@Req() request: PhoneRequest): Promise<Place[]> {
    const { phone } = request;
    return phone && (await this.phones.isNewest(phone)) ? this.places.list(phone.userId) : [];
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
