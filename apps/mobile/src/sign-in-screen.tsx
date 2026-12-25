import type { SignInAnswered, SignInAsk } from '@app/contracts';
import { clarity } from '@app/design/native';
import * as LocalAuthentication from 'expo-local-authentication';
import * as Notifications from 'expo-notifications';
import { type ComponentRef, useCallback, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, Keyboard, TextInput, View } from 'react-native';
import { useTexts } from './language';
import { FONT, useLook } from './look';
import { fill } from './news-words';
import { askServer, readPhone } from './phone';
import { Button, Frame, Notice, Words } from './ui';

// Face ID, a fingerprint or the phone's passcode. Null: the person unlocked it.
export async function unlock(reason: string): Promise<'no-lock' | 'cancelled' | null> {
  const level = await LocalAuthentication.getEnrolledLevelAsync();
  if (level === LocalAuthentication.SecurityLevel.NONE) return 'no-lock';
  const { success } = await LocalAuthentication.authenticateAsync({ promptMessage: reason });
  return success ? null : 'cancelled';
}

// A sign-in elsewhere that waits for this phone: looked for when the app comes to the front and when its push arrives.
export function useSignInAsk(): [SignInAsk | null, () => void] {
  const [ask, setAsk] = useState<SignInAsk | null>(null);
  const closed = useRef<string | null>(null);
  useEffect(() => {
    const look = async () => {
      const phone = await readPhone();
      if (!phone) return;
      const answer = (await askServer(phone, 'GET', '/api/phone/sign-in')) as { ask: SignInAsk | null };
      // One that is open stays until the person closes it, so that it can say how it ended.
      if (answer.ask && answer.ask.id !== closed.current) setAsk(answer.ask);
    };
    const quietly = () => void look().catch(() => {});
    quietly();
    const listeners = [
      AppState.addEventListener('change', (state) => state === 'active' && quietly()),
      Notifications.addNotificationReceivedListener(quietly),
    ];
    return () => {
      for (const listener of listeners) listener.remove();
    };
  }, []);
  const close = useCallback(() => {
    closed.current = ask?.id ?? null;
    setAsk(null);
  }, [ask]);
  return [ask, close];
}

// The person's own yes to a sign-in on another device: the number shown there, then Face ID, a fingerprint or the
// passcode. The phone's screen and not the server's page, as the app speaks here with its own secret.
export function SignInScreen({ ask, onDone }: { ask: SignInAsk; onDone: () => void }) {
  const { colors } = useLook();
  const { mobile, settings } = useTexts();
  const words = mobile.signIn;
  const [number, setNumber] = useState('');
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [end, setEnd] = useState<'approved' | 'refused' | 'ended' | null>(null);

  useEffect(() => {
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      onDone();
      return true;
    });
    return () => listener.remove();
  }, [onDone]);

  const answer = async (given: string | null) => {
    Keyboard.dismiss();
    setBusy(true);
    setProblem(null);
    try {
      const locked = given === null ? null : await unlock(words.unlock);
      if (locked === 'no-lock') setProblem(settings.phone.approveNoLock);
      if (locked) return;
      const phone = await readPhone();
      if (!phone) return setEnd('ended');
      const { result } = (await askServer(phone, 'POST', `/api/phone/sign-in/${ask.id}`, {
        number: given,
      })) as SignInAnswered;
      if (result === 'wrong-number') {
        setNumber('');
        setProblem(words.wrongNumber);
        field.current?.focus();
      } else setEnd(result === 'allowed' ? 'approved' : result);
    } catch {
      setProblem(words.failed);
    } finally {
      setBusy(false);
    }
  };

  if (end)
    return (
      <Frame title={words[`${end}Title`]} text={words[`${end}Text`]}>
        <Button label={words.done} variant="primary" onPress={onDone} />
      </Frame>
    );

  const device =
    ask.app && ask.system
      ? fill(words.device, { app: ask.app, system: ask.system })
      : (ask.app ?? ask.system ?? words.unknownDevice);
  return (
    <Frame title={words.title} text={words.text}>
      <View style={{ gap: clarity.space[0] }}>
        <Words look="label">{device}</Words>
        <Words look="supporting" tone="muted">
          {fill(words.address, { address: ask.address })}
        </Words>
      </View>
      {problem && (
        <Notice>
          <Words>{problem}</Words>
        </Notice>
      )}
      <View style={{ gap: clarity.space[0] }}>
        <Words look="label">{words.number}</Words>
        <TextInput
          ref={field}
          value={number}
          onChangeText={(text) => setNumber(text.replace(/\D/g, ''))}
          inputMode="numeric"
          maxLength={2}
          autoFocus
          accessibilityLabel={words.number}
          style={{
            fontFamily: FONT,
            fontSize: clarity.text['page-title'].fontSize,
            textAlign: 'center',
            color: colors.ink,
            backgroundColor: colors.panel,
            borderColor: colors['control-border'],
            borderWidth: 1,
            borderRadius: clarity.radius.control,
            minHeight: clarity.control['native-height'],
          }}
        />
      </View>
      <View style={{ gap: clarity.space[2] }}>
        <Button
          label={words.approve}
          variant="primary"
          busy={busy}
          disabled={number.length < 2}
          onPress={() => void answer(number)}
        />
        <Button label={words.notMe} disabled={busy} onPress={() => void answer(null)} />
        <Button label={words.notNow} variant="quiet" disabled={busy} onPress={onDone} />
      </View>
    </Frame>
  );
}
