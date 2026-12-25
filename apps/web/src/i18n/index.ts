import type { Language } from '@app/contracts';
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

const LAST_LANGUAGE = 'yana.language';

// The signed-in person's language, kept in this browser so that a reload starts in it.
export const lastLanguage = {
  get: () => localStorage.getItem(LAST_LANGUAGE),
  set: (language: Language) => localStorage.setItem(LAST_LANGUAGE, language),
  clear: () => localStorage.removeItem(LAST_LANGUAGE),
};

// The first language of the device that is turned on.
export const deviceLanguage = () => pickLanguage(LANGUAGES, navigator.languages);

// Shows the interface in a language: loads its file the first time and marks the page. The page stays as it is.
export async function showLanguage(language: Language): Promise<void> {
  if (i18n.language !== language) {
    const load = others[`../locales/${language}.json`];
    if (load && !i18n.hasResourceBundle(language, 'translation'))
      i18n.addResourceBundle(language, 'translation', (await load()).default);
    await i18n.changeLanguage(language);
  }
  if (typeof document === 'undefined') return;
  Object.assign(document.documentElement, documentLanguage(language));
  // Read by Yana Desktop and the phone app, which show their own texts in the same language (preload.cjs,
  // page-script.ts).
  document.documentElement.setAttribute('data-language', language);
}

// Starts in the person's last language here, else the device's. The app renders after this.
export async function startI18n(
  wanted: readonly string[] = [lastLanguage.get() ?? '', ...navigator.languages],
): Promise<void> {
  await i18n.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: en } },
    // React escapes what it renders.
    interpolation: { escapeValue: false },
  });
  await showLanguage(pickLanguage(LANGUAGES, wanted));
}

export { i18n };
