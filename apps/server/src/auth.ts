import { AsyncLocalStorage } from 'node:async_hooks';
import { text, untranslated } from '@app/text';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthEndpoint, createAuthMiddleware } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { fromNodeHeaders } from 'better-auth/node';
import { admin } from 'better-auth/plugins/admin';
import { twoFactor } from 'better-auth/plugins/two-factor';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Db } from './db';
import { schema } from './db';
import { consumeSetupLinks, hasUsers, isSetupTokenValid } from './setup/links';

export type Auth = ReturnType<typeof createAuth>;

// A request's headers for Better Auth, which keeps rate limits and sessions with the client's address.
export function authHeaders(request: FastifyRequest): Headers {
  const headers = fromNodeHeaders(request.headers);
  headers.set('x-forwarded-for', request.ip);
  return headers;
}

// Better Auth hands the one-time code of a sign-in to `sendOTP`. A phone's approval stands for that code
// (phones/sign-ins.controller.ts), so it goes to the call that asked for it and nowhere else.
export const oneTimeCode = new AsyncLocalStorage<{ userId?: string; otp?: string }>();

// Signs a person in without their password: a phone that a signed-in computer allowed. Without a path, only the
// server itself can call it.
const phoneSignIn = {
  id: 'phone-sign-in',
  endpoints: {
    signInPhone: createAuthEndpoint({ method: 'POST', body: z.object({ userId: z.string() }) }, async (ctx) => {
      const user = await ctx.context.internalAdapter.findUserById(ctx.body.userId);
      const session = user && (await ctx.context.internalAdapter.createSession(user.id));
      if (!session) throw new APIError('UNAUTHORIZED');
      await setSessionCookie(ctx, { session, user });
      return { ok: true };
    }),
  },
};

// Accounts sign in with an email address and a password. Nobody can sign up on their own: the only sign-up is the
// admin's, during setup, with the one-time setup link's token in the `x-setup-token` header.
export function createAuth(opts: {
  db: Db;
  secret: string;
  baseUrl: string;
  serverName: string;
  trustedOrigins: () => string[];
}) {
  const { db } = opts;
  return betterAuth({
    appName: opts.serverName,
    baseURL: opts.baseUrl,
    basePath: '/api/auth',
    secret: opts.secret,
    trustedOrigins: () => opts.trustedOrigins(),
    database: drizzleAdapter(db, { provider: 'pg', schema, transaction: true }),
    emailAndPassword: { enabled: true, minPasswordLength: 8, autoSignIn: true },
    user: {
      additionalFields: {
        timeZone: { type: 'string', required: false, input: false },
      },
    },
    rateLimit: { enabled: process.env.NODE_ENV !== 'test', storage: 'database' },
    databaseHooks: {
      session: {
        delete: {
          before: async (session, ctx) => {
            // A session check can clean up an idle login inside another request.
            // Deliberate sign-out and targeted revocation still cascade to the Watch.
            if (session.expiresAt > new Date() || ctx?.path === '/sign-out' || ctx?.path === '/revoke-session') return;
            const grants = schema.watchGrants;
            await db
              .update(grants)
              .set({ sessionId: null })
              .where(
                and(eq(grants.sessionId, session.id), eq(grants.userId, session.userId), isNull(grants.pendingUntil)),
              );
          },
        },
      },
      user: {
        create: {
          // The first account is the admin.
          before: async (user) => ({ data: { ...user, role: (await hasUsers(db)) ? 'user' : 'admin' } }),
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Two-step sign-in starts with an authenticator app: a phone's approval only takes the place of its code.
        if (ctx.path === '/two-factor/enable' && ctx.body?.method === 'otp')
          throw new APIError('BAD_REQUEST', untranslated('Set up two-step sign-in with an authenticator app'));
        if (ctx.path !== '/sign-up/email') return;
        if ((await hasUsers(db)) || !(await isSetupTokenValid(db, ctx.headers?.get('x-setup-token')))) {
          throw new APIError('FORBIDDEN', {
            code: 'SETUP_LINK_REQUIRED',
            message: text('auth.SETUP_LINK_REQUIRED'),
          });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/sign-up/email' && ctx.context.newSession) await consumeSetupLinks(db);
        // Account-wide actions also cover Watches whose original sign-ins already expired.
        const result = ctx.context.returned;
        const revoked =
          (ctx.path === '/revoke-other-sessions' || ctx.path === '/revoke-sessions') &&
          typeof result === 'object' &&
          result !== null &&
          'status' in result &&
          result.status === true;
        const changed = ctx.path === '/change-password' && ctx.body?.revokeOtherSessions && ctx.context.newSession;
        const owner = ctx.context.session?.user.id ?? ctx.context.newSession?.user.id;
        if (owner && (revoked || changed))
          await db.delete(schema.watchGrants).where(eq(schema.watchGrants.userId, owner));
      }),
    },
    // The admin plugin is used from the server only (People in Settings); its HTTP routes are closed in app.ts.
    plugins: [
      twoFactor({
        issuer: opts.serverName,
        otpOptions: {
          storeOTP: 'hashed',
          sendOTP: ({ user, otp }) => {
            if (user.twoFactorEnabled) Object.assign(oneTimeCode.getStore() ?? {}, { userId: user.id, otp });
          },
        },
      }),
      phoneSignIn,
      admin({ defaultRole: 'user', adminRoles: ['admin'] }),
    ],
  });
}
