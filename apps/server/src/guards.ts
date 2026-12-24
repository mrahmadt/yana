import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyRequest } from 'fastify';
import type { Auth } from './auth';
import type { Db } from './db';
import { SettingsStore } from './settings/settings-store';
import { isSetupTokenValid } from './setup/links';
import { AUTH, DB } from './tokens';

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'user';
  twoFactorEnabled: boolean;
};
export type AuthedRequest = FastifyRequest & { user?: SessionUser };

async function sessionUser(auth: Auth, request: FastifyRequest, disableRefresh = false): Promise<SessionUser | null> {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers), query: { disableRefresh } });
  if (!session) return null;
  const { id, name, email, role, twoFactorEnabled } = session.user as typeof session.user & {
    role?: string;
    twoFactorEnabled?: boolean | null;
  };
  return { id, name, email, role: role === 'admin' ? 'admin' : 'user', twoFactorEnabled: twoFactorEnabled === true };
}

// Signed in, whether or not two-step sign-in is still to be set up: the account's own pages.
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(@Inject(AUTH) private readonly auth: Auth) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    // A parallel /me read must leave renewal to get-session, which returns the new cookie.
    const user = await sessionUser(this.auth, request, request.headers['profile-prefetch'] === '1');
    if (!user) throw new UnauthorizedException('Sign in to continue');
    request.user = user;
    return true;
  }
}

// Signed in, and with two-step sign-in when the admin requires it for everyone.
@Injectable()
export class SignedInGuard implements CanActivate {
  constructor(
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
  ) {}

  protected async user(context: ExecutionContext): Promise<SessionUser> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    // An early read leaves a due renewal to get-session too.
    const user = await sessionUser(this.auth, request, request.headers['profile-prefetch'] === '1');
    if (!user) throw new UnauthorizedException('Sign in to continue');
    if (!user.twoFactorEnabled && (await this.settings.get()).mfaRequired)
      throw new ForbiddenException({ code: 'TWO_STEP_REQUIRED', message: 'Set up two-step sign-in to continue' });
    request.user = user;
    return user;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    await this.user(context);
    return true;
  }
}

@Injectable()
export class AdminGuard extends SignedInGuard {
  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const user = await this.user(context);
    if (user.role !== 'admin') throw new ForbiddenException('Only the admin can do this');
    return true;
  }
}

// Before the admin account exists, the setup link's token (in `x-setup-token`) opens the first setup screens.
@Injectable()
export class SetupTokenOrAdminGuard implements CanActivate {
  constructor(
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(DB) private readonly db: Db,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const token = request.headers['x-setup-token'];
    if (typeof token === 'string' && (await isSetupTokenValid(this.db, token))) return true;
    const user = await sessionUser(this.auth, request);
    if (user?.role === 'admin') return true;
    throw new ForbiddenException('This setup link has expired or was already used');
  }
}
