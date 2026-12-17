import { twoFactorClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';
import { i18n } from './i18n';

export const authClient = createAuthClient({ basePath: '/api/auth', plugins: [twoFactorClient()] });

// Better Auth's errors as one sentence for a person.
export function authErrorText(error: { message?: string; code?: string; status?: number } | null | undefined): string {
  if (!error) return i18n.t('common.failed');
  if (error.status === 429) return i18n.t('auth.tooMany');
  if (error.code === 'INVALID_EMAIL_OR_PASSWORD') return i18n.t('auth.wrongEmailOrPassword');
  if (error.code === 'INVALID_CODE' || error.code === 'INVALID_TWO_FACTOR_AUTHENTICATION')
    return i18n.t('auth.wrongCode');
  if (error.code === 'PASSWORD_TOO_SHORT') return i18n.t('auth.shortPassword');
  if (error.code === 'INVALID_PASSWORD') return i18n.t('auth.wrongPassword');
  return error.message || i18n.t('common.failed');
}
