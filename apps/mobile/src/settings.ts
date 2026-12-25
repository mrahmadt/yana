import { File, Paths } from 'expo-file-system';
import { LANGUAGES, type Language } from '../../../packages/contracts/src/languages';

// What the app remembers on the phone: the server it opens, and the look and language of its page, so that the
// app's own edges and texts match from the first moment.
export type Saved = { server: string | null; theme: 'light' | 'dark' | null; language: Language | null };

const file = new File(Paths.document, 'yana.json');

export function readSaved(): Saved {
  try {
    const { server, theme, language } = JSON.parse(file.textSync()) as Partial<Saved>;
    return {
      server: typeof server === 'string' ? server : null,
      theme: theme === 'light' || theme === 'dark' ? theme : null,
      language: LANGUAGES.find((each) => each === language) ?? null,
    };
  } catch {
    return { server: null, theme: null, language: null };
  }
}

export function save(saved: Saved) {
  file.writeSync(JSON.stringify(saved));
}
