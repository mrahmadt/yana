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
import { isSetupTokenValid } from './setup/links';
import { AUTH, DB } from './tokens';

export type SessionUser = { id: string; name: string; email: string; role: 'admin' | 'user' };
export type AuthedRequest = FastifyRequest & { user?: SessionUser };

async function sessionUser(auth: Auth, request: FastifyRequest): Promise<SessionUser | null> {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
  if (!session) return null;
  const { id, name, email, role } = session.user as typeof session.user & { role?: string };
  return { id, name, email, role: role === 'admin' ? 'admin' : 'user' };
}

@Injectable()
export class SignedInGuard implements CanActivate {
  constructor(@Inject(AUTH) private readonly auth: Auth) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const user = await sessionUser(this.auth, request);
    if (!user) throw new UnauthorizedException('Sign in to continue');
    request.user = user;
    return true;
  }
}

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(@Inject(AUTH) private readonly auth: Auth) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const user = await sessionUser(this.auth, request);
    if (!user) throw new UnauthorizedException('Sign in to continue');
    if (user.role !== 'admin') throw new ForbiddenException('Only the admin can do this');
    request.user = user;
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
