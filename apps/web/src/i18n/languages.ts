import type { Language } from '@app/contracts';

// The interface languages that are turned on. English is always first: it is the fallback for every text.
export const LANGUAGES: readonly Language[] = ['en', 'ar', 'es'];

// Each language by its own name, which is not translated.
export const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', ar: 'العربية', es: 'Español' };

// The first of the wanted languages (the browser's, in order) that is turned on, by its base code; English otherwise.
export function pickLanguage(enabled: readonly Language[], wanted: readonly string[]): Language {
  for (const tag of wanted) {
    const base = tag.toLowerCase().split('-')[0];
    const found = enabled.find((each) => each === base);
    if (found) return found;
  }
  return 'en';
}
