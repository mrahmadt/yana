import { lockAsync, OrientationLock } from 'expo-screen-orientation';
import { Platform } from 'react-native';

// Whether the phone may be turned on its side. An iPad always may.
export const allowTurning = (allowed: boolean) =>
  lockAsync(
    Platform.OS === 'ios' && Platform.isPad
      ? OrientationLock.ALL
      : allowed
        ? OrientationLock.DEFAULT
        : OrientationLock.PORTRAIT_UP,
  ).catch(() => {});
