import type { Language, Me } from '@app/contracts';
import { api } from '../api';
import { deviceLanguage, lastLanguage, showLanguage } from '../i18n';
import { LANGUAGES, pickLanguage } from '../i18n/languages';

// Shows the interface in the account's language, on every device. At the first use the account has none: the device's
// is saved, unless another device was first. With one language there is nothing to choose, and nothing is saved.
export async function showAccountLanguage({ user }: Me): Promise<void> {
  if (LANGUAGES.length < 2) return;
  const saved = user.language ?? (await saveFirst(deviceLanguage()));
  const language = pickLanguage(LANGUAGES, [saved]);
  await showLanguage(language);
  lastLanguage.set(language);
}

// Not saved: the next start tries again, and the person goes on in the device's language.
const saveFirst = (language: Language) =>
  api<{ language: Language }>('POST', '/api/me/first-language', { language }).then(
    (answer) => answer.language,
    () => language,
  );

// Nobody is signed in: the screens follow the device again.
export async function showDeviceLanguage(): Promise<void> {
  lastLanguage.clear();
  await showLanguage(deviceLanguage());
}
