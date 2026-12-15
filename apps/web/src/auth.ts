import { twoFactorClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';

export const authClient = createAuthClient({ basePath: '/api/auth', plugins: [twoFactorClient()] });

// Better Auth's errors as one sentence for a person.
export function authErrorText(error: { message?: string; code?: string; status?: number } | null | undefined): string {
  if (!error) return 'Something went wrong. Try again.';
  if (error.status === 429) return 'Too many attempts. Wait a minute and try again.';
  if (error.code === 'INVALID_EMAIL_OR_PASSWORD') return 'The email address or password is not right.';
  if (error.code === 'INVALID_CODE' || error.code === 'INVALID_TWO_FACTOR_AUTHENTICATION')
    return 'That code is not right. Try the newest code from your app.';
  if (error.code === 'PASSWORD_TOO_SHORT') return 'Use at least 8 characters for the password.';
  if (error.code === 'INVALID_PASSWORD') return 'That password is not right.';
  return error.message || 'Something went wrong. Try again.';
}
