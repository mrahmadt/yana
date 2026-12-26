import { type NativeModule, requireNativeModule } from 'expo';
import { Platform } from 'react-native';
import { readPin } from '../../desktop/src/rules';

// The direct way at home, on the phone's side (modules/home-direct).
declare class HomeDirect extends NativeModule<{ onNetwork(): void }> {
  setPin(host: string, port: number, key: string): Promise<void>;
  clearPin(): Promise<void>;
}
const native = requireNativeModule<HomeDirect>('HomeDirect');

// What the page asks for with `direct`: from the answer on, the web view accepts this certificate and no other. Anything
// that is not a pin for a home network clears it, and is answered the same.
export async function acceptHome(args: unknown): Promise<null> {
  const pin = readPin(args);
  await (pin ? native.setPin(pin.host, pin.port, pin.key) : native.clearPin());
  return null;
}

// An iPhone is on another network. Android's web view tells its page by itself.
export const onNetwork = (changed: () => void) =>
  Platform.OS === 'ios' ? native.addListener('onNetwork', changed) : undefined;
