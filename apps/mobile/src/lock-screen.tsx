import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, Keyboard } from 'react-native';
import { useTexts } from './language';
import { follow } from './lock';
import { unlock } from './sign-in-screen';
import { Button, Frame } from './ui';

// The person's own lock on Yana (Settings › Phone app). `locked`: it waits for Face ID, a fingerprint or the passcode.
// `covered`: the app is not in front, and the phone's list of open apps does not show what is in it.
export function useLock(on: boolean): { locked: boolean; covered: boolean; open: () => void } {
  const [locked, setLocked] = useState(on);
  const [covered, setCovered] = useState(false);
  useEffect(() => {
    if (!on) {
      setLocked(false);
      setCovered(false);
      return;
    }
    let left: number | null = null;
    const listener = AppState.addEventListener('change', (phase) => {
      const next = follow(left, phase, Date.now());
      left = next.left;
      if (next.lock) {
        Keyboard.dismiss();
        setLocked(true);
      }
      setCovered(phase !== 'active');
    });
    return () => listener.remove();
  }, [on]);
  return { locked, covered, open: useCallback(() => setLocked(false), []) };
}

// Android's passcode is a screen of its own: Yana comes to the front again as it closes, and must not ask once more.
const SETTLED_MS = 1000;

export function LockScreen({ onOpen }: { onOpen: () => void }) {
  const words = useTexts().mobile.lock;
  const [busy, setBusy] = useState(false);
  const asking = useRef(false);
  const asked = useRef(0);

  const ask = useCallback(async () => {
    if (asking.current) return;
    asking.current = true;
    setBusy(true);
    try {
      // A phone without a screen lock has nothing to ask for.
      if ((await unlock(words.unlock)) !== 'cancelled') onOpen();
    } finally {
      asking.current = false;
      asked.current = Date.now();
      setBusy(false);
    }
  }, [words.unlock, onOpen]);

  // By itself when it appears, and when the person comes back to it.
  const latest = useRef(ask);
  latest.current = ask;
  useEffect(() => {
    const quietly = () => void latest.current().catch(() => {});
    let away = AppState.currentState !== 'active';
    if (!away) quietly();
    const listener = AppState.addEventListener('change', (phase) => {
      if (phase === 'background') away = true;
      if (phase !== 'active' || !away) return;
      away = false;
      if (Date.now() - asked.current > SETTLED_MS) quietly();
    });
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      BackHandler.exitApp();
      return true;
    });
    return () => {
      listener.remove();
      back.remove();
    };
  }, []);

  return (
    <Frame title={words.title}>
      <Button label={words.open} variant="primary" busy={busy} onPress={() => void ask().catch(() => {})} />
    </Frame>
  );
}
