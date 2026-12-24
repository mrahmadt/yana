import { File, Paths } from 'expo-file-system';

// What the app remembers on the phone: the server it opens, and the look the person chose there, so that the app's
// own edges match from the first moment.
export type Saved = { server: string | null; theme: 'light' | 'dark' | null };

const file = new File(Paths.document, 'yana.json');

export function readSaved(): Saved {
  try {
    const { server, theme } = JSON.parse(file.textSync()) as Partial<Saved>;
    return {
      server: typeof server === 'string' ? server : null,
      theme: theme === 'light' || theme === 'dark' ? theme : null,
    };
  } catch {
    return { server: null, theme: null };
  }
}

export function save(saved: Saved) {
  file.writeSync(JSON.stringify(saved));
}
