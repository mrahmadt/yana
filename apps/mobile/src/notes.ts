import { type NativeModule, requireOptionalNativeModule } from 'expo';
import { Alert } from 'react-native';
import { textsNow } from './language';

// The notes spoken to the phone that wait for a connection (modules/spoken-notes on the iPhone, modules/widget on
// Android).
declare class SpokenNotes extends NativeModule {
  count(): Promise<number>;
  forget(): Promise<void>;
  sendNow(): Promise<void>;
}
const native = requireOptionalNativeModule<SpokenNotes>('SpokenNotes');

export const sendNotes = async () => native?.sendNow();

// Before the person leaves their account: what waits is deleted, so that it reaches no other one. False: they stay.
export async function leaveNotes(): Promise<boolean> {
  if (!native) return true;
  if ((await native.count()) > 0) {
    const { title, text, cancel, leave } = textsNow().mobile.notes;
    const goes = await new Promise<boolean>((resolve) =>
      Alert.alert(title, text, [
        { text: cancel, style: 'cancel', onPress: () => resolve(false) },
        { text: leave, style: 'destructive', onPress: () => resolve(true) },
      ]),
    );
    if (!goes) return false;
  }
  await native.forget();
  return true;
}
