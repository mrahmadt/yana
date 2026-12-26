import { File } from 'expo-file-system';
import {
  clearSharedPayloads,
  getResolvedSharedPayloadsAsync,
  getSharedPayloads,
  type SharePayload,
} from 'expo-sharing';
import { Platform } from 'react-native';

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

export async function readShared(): Promise<SharedItem[]> {
  const items = getSharedPayloads();
  // Android gives a file by an address without its name: the library asks for it. Not for a link, which it would open.
  const known = Platform.OS === 'android' && !items.every(isText) ? await getResolvedSharedPayloadsAsync() : [];
  return items.map((item, index) => {
    if (isText(item)) return { text: item.value };
    const file = new File(item.value);
    const name = known[index]?.originalName ?? file.name;
    return { file: { name, type: item.mimeType ?? '', size: file.size ?? 0 } };
  });
}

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
