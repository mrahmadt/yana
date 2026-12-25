import type { Language } from '@app/contracts';

export { LANGUAGES, pickLanguage } from '@app/contracts';

// Each language by its own name, which is not translated.
export const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', ar: 'العربية', es: 'Español' };
