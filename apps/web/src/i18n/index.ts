import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../locales/en.json';
import { LANGUAGES, pickLanguage } from './languages';

// The interface's text (docs/translating.md). English is part of the app; another language's file is loaded only
// for the people who get it, and a text that it lacks shows in English.
const others = import.meta.glob<{ default: Record<string, unknown> }>(['../locales/*.json', '!../locales/en.json']);

// The language and direction of the page for a language.
export function documentLanguage(lng: string): { lang: string; dir: 'ltr' | 'rtl' } {
  return { lang: lng, dir: i18n.dir(lng) };
}

// Picks the language, loads its file and marks the page. The app renders after this.
export async function startI18n(wanted: readonly string[] = navigator.languages ?? []): Promise<void> {
  const lng = pickLanguage(LANGUAGES, wanted);
  const resources: Record<string, { translation: Record<string, unknown> }> = { en: { translation: en } };
  const load = others[`../locales/${lng}.json`];
  if (lng !== 'en' && load) resources[lng] = { translation: (await load()).default };
  await i18n.use(initReactI18next).init({
    lng: resources[lng] ? lng : 'en',
    fallbackLng: 'en',
    resources,
    // React escapes what it renders.
    interpolation: { escapeValue: false },
  });
  if (typeof document !== 'undefined') {
    const { lang, dir } = documentLanguage(i18n.language);
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
  }
}

export { i18n };
