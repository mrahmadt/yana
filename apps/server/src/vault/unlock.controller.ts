import { VAULT_UNLOCK_MINUTES, type VaultUnlock, VaultUnlockSchema } from '@app/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq, gt } from 'drizzle-orm';
import type { Auth } from '../auth';
import type { Db } from '../db';
import { vaultUnlocks } from '../db/schema';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { AUTH, DB } from '../tokens';

const TRIES = 5;
const TRIES_WINDOW_MS = 15 * 60_000;

// The session's Confirm it's you window, shared by the vault's routes.
@Injectable()
export class VaultUnlocks {
  // Wrong passwords by person, the times of the latest ones. Kept in memory: a restart forgets them.
  private readonly wrong = new Map<string, number[]>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AUTH) private readonly auth: Auth,
  ) {}

  async sessionId(request: AuthedRequest): Promise<string> {
    const found = await this.auth.api.getSession({
      headers: fromNodeHeaders(request.headers),
      query: { disableRefresh: true },
    });
    if (!found) throw new UnauthorizedException('Sign in to continue');
    return found.session.id;
  }

  async until(request: AuthedRequest): Promise<Date | null> {
    const sessionId = await this.sessionId(request);
    const [row] = await this.db
      .select({ until: vaultUnlocks.until })
      .from(vaultUnlocks)
      .where(and(eq(vaultUnlocks.sessionId, sessionId), gt(vaultUnlocks.until, new Date())));
    return row?.until ?? null;
  }

  // Checks the person's password, with a limit on wrong ones.
  async confirm(request: AuthedRequest, password: string): Promise<void> {
    const userId = request.user?.id ?? '';
    const now = Date.now();
    const recent = (this.wrong.get(userId) ?? []).filter((at) => now - at < TRIES_WINDOW_MS);
    if (recent.length >= TRIES)
      throw new HttpException(
        'Too many wrong passwords. Wait 15 minutes, then try again.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    const right = await this.auth.api
      .verifyPassword({ body: { password }, headers: fromNodeHeaders(request.headers) })
      .then(() => true)
      .catch(() => false);
    if (!right) {
      this.wrong.set(userId, [...recent, now]);
      throw new HttpException('That password isn’t right. Try again.', HttpStatus.BAD_REQUEST);
    }
    this.wrong.delete(userId);
  }

  async unlock(request: AuthedRequest, password: string): Promise<Date> {
    await this.confirm(request, password);
    const sessionId = await this.sessionId(request);
    const until = new Date(Date.now() + VAULT_UNLOCK_MINUTES * 60_000);
    await this.db
      .insert(vaultUnlocks)
      .values({ sessionId, until })
      .onConflictDoUpdate({ target: vaultUnlocks.sessionId, set: { until } });
    return until;
  }

  async lock(request: AuthedRequest) {
    await this.db.delete(vaultUnlocks).where(eq(vaultUnlocks.sessionId, await this.sessionId(request)));
  }
}

@Controller('api/vault/unlock')
@UseGuards(SignedInGuard)
export class VaultUnlockController {
  constructor(@Inject(VaultUnlocks) private readonly unlocks: VaultUnlocks) {}

  @Get()
  @Header('cache-control', 'no-store')
  async state(@Req() request: AuthedRequest): Promise<VaultUnlock> {
    return { until: (await this.unlocks.until(request))?.toISOString() ?? null };
  }

  @Post()
  @HttpCode(200)
  async open(@Req() request: AuthedRequest, @Body() body: unknown): Promise<VaultUnlock> {
    const { password } = parseBody(VaultUnlockSchema, body);
    return { until: (await this.unlocks.unlock(request, password)).toISOString() };
  }

  @Delete()
  @HttpCode(204)
  async close(@Req() request: AuthedRequest): Promise<void> {
    await this.unlocks.lock(request);
  }
}
