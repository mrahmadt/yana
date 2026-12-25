// The languages of Yana's interface that an account can be set to. The web app says which of them are turned on
// (apps/web/src/i18n/languages.ts).
export const LANGUAGE_CODES = ['en', 'ar', 'es'] as const;
export type Language = (typeof LANGUAGE_CODES)[number];
