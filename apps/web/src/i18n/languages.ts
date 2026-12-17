// The interface languages that are turned on. English is always first: it is the fallback for every text.
export const LANGUAGES = ['en'] as const;

// The first of the wanted languages (the browser's, in order) that is turned on, by its base code; English otherwise.
export function pickLanguage(enabled: readonly string[], wanted: readonly string[]): string {
  for (const tag of wanted) {
    const base = tag.toLowerCase().split('-')[0];
    if (base && enabled.includes(base)) return base;
  }
  return 'en';
}
