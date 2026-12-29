import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  WatchAnswerSchema,
  WatchButtonsSchema,
  WatchCaptureSchema,
  type WatchGrant,
  type WatchHome,
  WatchLinkSchema,
  WatchRunSchema,
  type WatchSettings,
} from '@app/contracts';
import {
  Body,
  type CanActivate,
  Controller,
  Delete,
  type ExecutionContext,
  Get,
  Header,
  HttpCode,
  Inject,
  Injectable,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, eq, gt, sql } from 'drizzle-orm';
import { ChatService } from '../chat/chat.service';
import type { Db } from '../db';
import { phones, session, user } from '../db/schema';
import { BadRequestException, NotFoundException, UnauthorizedException } from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { SettingsStore } from '../settings/settings-store';
import { DB } from '../tokens';
import { VaultUnlocks } from '../vault/unlock.controller';
import { PhonesService } from './phones.service';
import { WatchNews } from './watch-news';
import { WatchRoutines } from './watch-routines';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const until = sql`now() + interval '14 days'`;
const valid = gt(phones.watchUntil, sql`now()`);

// Only the signed-in page on this iPhone can replace or renew its Watch's access. A late
// acknowledgement or removal for an older link cannot affect a newer pairing.
@Controller('api/phone/watch')
@UseGuards(SignedInGuard)
export class WatchSettingsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(VaultUnlocks) private readonly sessions: VaultUnlocks,
    @Inject(WatchRoutines) private readonly routines: WatchRoutines,
  ) {}

  private async phone(request: AuthedRequest) {
    const sessionId = await this.sessions.sessionId(request);
    const [phone] = await this.db
      .select({
        id: phones.id,
        userId: phones.userId,
        link: sql<string | null>`case when ${valid} then ${phones.watchLink} end`,
      })
      .from(phones)
      .where(
        and(eq(phones.sessionId, sessionId), eq(phones.userId, request.user?.id ?? ''), eq(phones.platform, 'ios')),
      );
    if (!phone) throw new BadRequestException('phones.notConnected');
    return phone;
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async settings(@Req() request: AuthedRequest): Promise<WatchSettings> {
    const { userId, link } = await this.phone(request);
    return { link, ...(await this.routines.settings(userId)) };
  }

  @Put()
  async buttons(@Req() request: AuthedRequest, @Body() body: unknown): Promise<WatchSettings> {
    const { userId, link } = await this.phone(request);
    await this.routines.save(userId, parseBody(WatchButtonsSchema, body).buttons);
    return { link, ...(await this.routines.settings(userId)) };
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async pair(@Req() request: AuthedRequest): Promise<WatchGrant> {
    const { id, userId } = await this.phone(request);
    const token = randomBytes(32).toString('base64url');
    const link = randomUUID();
    const [paired] = await this.db
      .update(phones)
      .set({ watchLink: link, watchHash: hash(token), watchUntil: until })
      .where(eq(phones.id, id))
      .returning({ id: phones.id });
    if (!paired) throw new BadRequestException('phones.notConnected');
    return { token, link, person: userId };
  }

  @Post('renew')
  @HttpCode(204)
  async renew(@Req() request: AuthedRequest, @Body() body: unknown) {
    const { link } = parseBody(WatchLinkSchema, body);
    const { id } = await this.phone(request);
    const [renewed] = await this.db
      .update(phones)
      .set({ watchUntil: until })
      .where(and(eq(phones.id, id), eq(phones.watchLink, link), valid))
      .returning({ id: phones.id });
    if (!renewed) throw new NotFoundException('phones.notConnected');
  }

  @Delete(':link')
  @HttpCode(204)
  async remove(@Req() request: AuthedRequest, @Param('link', ParseUUIDPipe) link: string) {
    const { id } = await this.phone(request);
    await this.db
      .update(phones)
      .set({ watchLink: null, watchHash: null, watchUntil: null })
      .where(and(eq(phones.id, id), eq(phones.watchLink, link)));
  }
}

type WatchRequest = AuthedRequest & { watchUser: string };

@Injectable()
export class WatchGuard implements CanActivate {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
  ) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<WatchRequest>();
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (!token) throw new UnauthorizedException('phones.openAgain');
    const [found] = await this.db
      .select({ id: user.id, banned: user.banned, mfa: user.twoFactorEnabled })
      .from(phones)
      .innerJoin(session, eq(session.id, phones.sessionId))
      .innerJoin(user, eq(user.id, session.userId))
      .where(
        and(
          eq(phones.watchHash, hash(token)),
          eq(phones.platform, 'ios'),
          valid,
          eq(user.id, phones.userId),
          gt(session.expiresAt, sql`now()`),
        ),
      );
    if (!found || found.banned || (!found.mfa && (await this.settings.get()).mfaRequired))
      throw new UnauthorizedException('phones.openAgain');
    request.watchUser = found.id;
    return true;
  }
}

@Controller('api/watch')
@UseGuards(WatchGuard)
export class WatchController {
  constructor(
    @Inject(PhonesService) private readonly phones: PhonesService,
    @Inject(ChatService) private readonly chat: ChatService,
    @Inject(WatchRoutines) private readonly routines: WatchRoutines,
    @Inject(WatchNews) private readonly news: WatchNews,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async home(@Req() { watchUser }: WatchRequest): Promise<WatchHome> {
    const [target, buttons, news] = await Promise.all([
      this.phones.captureTarget(watchUser).catch((error) => {
        if (error instanceof NotFoundException) return null;
        throw error;
      }),
      this.routines.buttons(watchUser),
      this.news.read(watchUser),
    ]);
    return { target, buttons, ...news };
  }

  @Post('capture')
  @HttpCode(200)
  capture(@Req() { watchUser }: WatchRequest, @Body() body: unknown) {
    return this.phones.capture(this.chat, watchUser, parseBody(WatchCaptureSchema, body), 'watch');
  }

  @Post('run')
  @HttpCode(200)
  run(@Req() { watchUser }: WatchRequest, @Body() body: unknown) {
    return this.routines.run(watchUser, parseBody(WatchRunSchema, body));
  }

  @Post('answer')
  @HttpCode(204)
  answer(@Req() { watchUser }: WatchRequest, @Body() body: unknown) {
    return this.news.answer(watchUser, parseBody(WatchAnswerSchema, body));
  }
}
