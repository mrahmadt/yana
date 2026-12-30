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
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { ChatService } from '../chat/chat.service';
import type { Db } from '../db';
import { phones, user, watchGrants } from '../db/schema';
import { BadRequestException, ForbiddenException, NotFoundException, UnauthorizedException } from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { SettingsStore } from '../settings/settings-store';
import { DB } from '../tokens';
import { VaultUnlocks } from '../vault/unlock.controller';
import { PhonesService } from './phones.service';
import { WatchNews } from './watch-news';
import { WatchRoutines } from './watch-routines';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const pending = gt(watchGrants.pendingUntil, sql`now()`);
const confirmed = isNull(watchGrants.pendingUntil);

// The removal key can authenticate only DELETE for the one link whose hash matches.
// This lets the iPhone finish signing out even after the old login has gone.
type SettingsRequest = AuthedRequest & { removalHash?: string };
@Injectable()
class WatchSettingsGuard extends SignedInGuard {
  override async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<SettingsRequest>();
    const key = /^Bearer ([\w-]{43})$/.exec(request.headers.authorization ?? '')?.[1];
    if (request.method !== 'DELETE' || !key) return super.canActivate(context);
    request.removalHash = hash(key);
    return true;
  }
}

@Controller('api/phone/watch')
@UseGuards(WatchSettingsGuard)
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
        sessionId: phones.sessionId,
        userId: phones.userId,
        link: watchGrants.link,
      })
      .from(phones)
      .leftJoin(
        watchGrants,
        and(eq(watchGrants.sessionId, phones.sessionId), eq(watchGrants.userId, phones.userId), confirmed),
      )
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
    const { sessionId, userId } = await this.phone(request);
    const token = randomBytes(32).toString('base64url');
    const removalKey = randomBytes(32).toString('base64url');
    const link = randomUUID();
    const grant = {
      link,
      userId,
      sessionId,
      tokenHash: hash(token),
      removalHash: hash(removalKey),
      pendingUntil: sql`now() + interval '1 minute'`,
    };
    await this.db.insert(watchGrants).values(grant).onConflictDoUpdate({ target: watchGrants.sessionId, set: grant });
    return { token, removalKey, link, person: userId };
  }

  @Post('confirm')
  @HttpCode(204)
  async confirm(@Req() request: AuthedRequest, @Body() body: unknown) {
    const { link } = parseBody(WatchLinkSchema, body);
    const { sessionId } = await this.phone(request);
    const [saved] = await this.db
      .update(watchGrants)
      .set({ pendingUntil: null })
      .where(and(eq(watchGrants.sessionId, sessionId), eq(watchGrants.link, link), pending))
      .returning({ link: watchGrants.link });
    if (!saved) throw new NotFoundException('phones.notConnected');
  }

  @Delete(':link')
  @HttpCode(204)
  async remove(@Req() request: SettingsRequest, @Param('link', ParseUUIDPipe) link: string) {
    const authorized = request.removalHash
      ? eq(watchGrants.removalHash, request.removalHash)
      : eq(watchGrants.sessionId, (await this.phone(request)).sessionId);
    const matches = eq(watchGrants.link, link);
    const [removed] = await this.db
      .delete(watchGrants)
      .where(and(matches, authorized))
      .returning({ link: watchGrants.link });
    // A retry after a lost reply succeeds only if this link is already gone.
    if (!removed && (await this.db.$count(watchGrants, matches))) throw new NotFoundException('phones.notConnected');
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
      .select({ id: user.id, banned: user.banned, mfa: user.twoFactorEnabled, pendingUntil: watchGrants.pendingUntil })
      .from(watchGrants)
      .innerJoin(user, eq(user.id, watchGrants.userId))
      // The Watch fetches Home as it saves the handoff, before the iPhone receives its reply.
      .where(and(eq(watchGrants.tokenHash, hash(token)), or(confirmed, pending)));
    if (!found || found.banned || (!found.mfa && (await this.settings.get()).mfaRequired))
      throw new UnauthorizedException('phones.openAgain');
    // Refuse actions until confirmation without telling the Watch to erase a valid handoff.
    if (found.pendingUntil && request.method !== 'GET') throw new ForbiddenException('phones.notConnected');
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
      this.phones.watchTarget(watchUser),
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
