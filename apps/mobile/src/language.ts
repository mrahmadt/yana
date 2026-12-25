import * as SecureStore from 'expo-secure-store';
import { createContext, use } from 'react';
import { Platform, Settings } from 'react-native';
import { LANGUAGES, type Language, pickLanguage } from '../../../packages/contracts/src/languages';
import ar from '../../web/src/locales/ar.json';
import en from '../../web/src/locales/en.json';
import es from '../../web/src/locales/es.json';
import { readSaved } from './settings';

// The app's own texts, from the web app's files (docs/translating.md), in the language that the server's page was
// last in; before the first one, in the phone's. What iOS and Android show by themselves, such as the reason beside a
// permission question, follows the phone's language (app.config.ts).
const texts: Record<Language, typeof en> = { en, ar, es };

export const LanguageContext = createContext<Language>('en');
export const useTexts = () => texts[use(LanguageContext)];

// The phone's languages, the first one first. On iOS, Intl would say only the one that the app itself runs in.
export function phoneLanguages(): string[] {
  const named = Platform.OS === 'ios' ? (Settings.get('AppleLanguages') as string[] | undefined) : undefined;
  return named?.length ? named : [Intl.DateTimeFormat().resolvedOptions().locale];
}

export const shownLanguage = (saved = readSaved().language) =>
  pickLanguage(LANGUAGES, [saved ?? '', ...phoneLanguages()]);

// Outside the screens, such as for a push that starts the app without them.
export const textsNow = () => texts[shownLanguage()];

// The iOS notification extension writes a push's words in it (plugins/notification-service).
export const tellExtension = (language: Language) =>
  SecureStore.setItemAsync('yana.language', language, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
