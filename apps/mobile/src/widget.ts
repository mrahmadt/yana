import { type NativeModule, requireNativeModule } from 'expo';
import * as SecureStore from 'expo-secure-store';
import { Linking, Platform } from 'react-native';
import { shownLanguage } from './language';
import { widgetPath } from './messages';
import { readSaved } from './settings';

// The app's side of the widgets (plugins/widget on the iPhone, modules/widget on Android), which ask the server by
// themselves.
declare class Widget extends NativeModule {
  // iOS: they read what they need in the keychain.
  reload(): void;
  // Android: they are given it. Ends when they show the answer.
  tell(saved: string | null): Promise<void>;
}
const native = requireNativeModule<Widget>('Widget');

// Something changed: they ask again.
export async function reloadWidgets(): Promise<void> {
  if (Platform.OS === 'ios') return native.reload();
  // One after the other: else what was read before a new sign-in could be written after it.
  telling = telling.then(tellAndroid).catch(() => {});
  await telling;
}
let telling = Promise.resolve();

async function tellAndroid() {
  // src/phone.ts.
  const phone = await SecureStore.getItemAsync('yana.phone').catch(() => null);
  const { lock } = readSaved();
  await native.tell(phone && JSON.stringify({ ...JSON.parse(phone), language: shownLanguage(), lock }));
}

// With Yana's lock on, they show no names and no messages.
export async function tellWidgets(lock: boolean): Promise<void> {
  if (Platform.OS === 'ios') {
    const options = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
    await (lock
      ? SecureStore.setItemAsync('yana.lock', 'on', options)
      : SecureStore.deleteItemAsync('yana.lock', options));
  }
  await reloadWidgets();
}

// The page of the widget that started the app.
export const startWidget = async () => widgetPath(await Linking.getInitialURL().catch(() => null));

export const onWidget = (open: (path: string) => void) =>
  Linking.addEventListener('url', ({ url }) => {
    const path = widgetPath(url);
    if (path) open(path);
  });
