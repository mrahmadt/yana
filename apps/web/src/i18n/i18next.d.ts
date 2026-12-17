// Registers the English file's keys with their exact text, so that a wrong key or a missing value fails the type check.
// `resources.d.ts` is generated from `locales/en.json`: run `pnpm --filter @app/web run text:types` after changing it.
import type Resources from './resources';

declare module 'i18next' {
  interface CustomTypeOptions {
    enableSelector: false;
    defaultNS: 'translation';
    resources: { translation: Resources['en'] };
  }
}
