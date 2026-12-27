import { type NativeModule, requireNativeModule } from 'expo';
import * as SecureStore from 'expo-secure-store';
import { Linking, Platform } from 'react-native';
import { widgetPath } from './messages';

// The app's side of the iPhone's widgets (plugins/widget), which ask the server by themselves.
declare class Widget extends NativeModule {
  reload(): void;
}
const native = Platform.OS === 'ios' ? requireNativeModule<Widget>('Widget') : null;

// Something changed: they ask again.
export const reloadWidgets = () => native?.reload();

// With Yana's lock on, they show no names and no messages.
export async function tellWidgets(lock: boolean): Promise<void> {
  if (!native) return;
  const options = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
  await (lock
    ? SecureStore.setItemAsync('yana.lock', 'on', options)
    : SecureStore.deleteItemAsync('yana.lock', options));
  reloadWidgets();
}

// The page of the widget that started the app.
export const startWidget = async () => (native ? widgetPath(await Linking.getInitialURL().catch(() => null)) : null);

export const onWidget = (open: (path: string) => void) =>
  Linking.addEventListener('url', ({ url }) => {
    const path = widgetPath(url);
    if (path) open(path);
  });
