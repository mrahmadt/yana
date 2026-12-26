import { File } from 'expo-file-system';
import { clearSharedPayloads, getSharedPayloads, type SharePayload } from 'expo-sharing';

// What another app shared to Yana. It waits in the phone until the page has taken it or the person has left the page.

// As `SHARE_PATH` of the web app: the page where the person chooses who gets it.
export const SHARE_PATH = '/share';

export type SharedItem = { text: string } | { file: { name: string; type: string; size: number } };

const isText = ({ shareType }: SharePayload) => shareType === 'text' || shareType === 'url';

export const isShared = () => getSharedPayloads().length > 0;

// Each share is told once: coming back to the app does not open the page again.
let told = '';
export function newShare(): boolean {
  const now = JSON.stringify(getSharedPayloads());
  if (now === told) return false;
  told = now;
  return now !== '[]';
}

export const readShared = (): SharedItem[] =>
  getSharedPayloads().map((item) => {
    if (isText(item)) return { text: item.value };
    const file = new File(item.value);
    return { file: { name: file.name, type: item.mimeType ?? '', size: file.size ?? 0 } };
  });

// The content of one of them, in base64.
export async function sharedFile(index: unknown): Promise<string> {
  const item = typeof index === 'number' ? getSharedPayloads()[index] : undefined;
  if (!item || isText(item)) throw new Error('Nothing is shared');
  return new File(item.value).base64();
}

export function endShare() {
  told = '';
  clearSharedPayloads();
}
