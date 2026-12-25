// The languages of Yana's interface that an account can be set to.
export const LANGUAGE_CODES = ['en', 'ar', 'es'] as const;
export type Language = (typeof LANGUAGE_CODES)[number];

// The ones that are turned on, for the web, desktop and phone apps. English is always first: it is the fallback for
// every text.
export const LANGUAGES: readonly Language[] = ['en', 'ar', 'es'];

// The first of the wanted languages (the device's, in order) that is turned on, by its base code; English otherwise.
export function pickLanguage(enabled: readonly Language[], wanted: readonly string[]): Language {
  for (const tag of wanted) {
    const base = tag.toLowerCase().split('-')[0];
    const found = enabled.find((each) => each === base);
    if (found) return found;
  }
  return 'en';
}
