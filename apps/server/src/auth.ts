import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { admin } from 'better-auth/plugins/admin';
import { twoFactor } from 'better-auth/plugins/two-factor';
import type { Db } from './db';
import { schema } from './db';
import { consumeSetupLinks, hasUsers, isSetupTokenValid } from './setup/links';

export type Auth = ReturnType<typeof createAuth>;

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
      user: {
        create: {
          // The first account is the admin.
          before: async (user) => ({ data: { ...user, role: (await hasUsers(db)) ? 'user' : 'admin' } }),
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/sign-up/email') return;
        if ((await hasUsers(db)) || !(await isSetupTokenValid(db, ctx.headers?.get('x-setup-token')))) {
          throw new APIError('FORBIDDEN', {
            code: 'SETUP_LINK_REQUIRED',
            message: 'This setup link has expired or was already used. Ask for a new one.',
          });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/sign-up/email' && ctx.context.newSession) await consumeSetupLinks(db);
      }),
    },
    // The admin plugin is used from the server only (People in Settings); its HTTP routes are closed in app.ts.
    plugins: [twoFactor({ issuer: opts.serverName }), admin({ defaultRole: 'user', adminRoles: ['admin'] })],
  });
}
