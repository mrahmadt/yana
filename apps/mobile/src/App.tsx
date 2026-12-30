import { clarity } from '@app/design/native';
import * as Notifications from 'expo-notifications';
import * as SplashScreen from 'expo-splash-screen';
import { use, useEffect, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  StatusBar,
  StyleSheet,
  useColorScheme,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { nameAnswers } from './answers';
import { ConnectScreen, UnreachableScreen } from './connect-screens';
import { acceptHome } from './home-direct';
import { offerActions, startAction } from './icon-actions';
import { LanguageContext, shownLanguage, tellExtension, useTexts } from './language';
import { LockScreen, useLock } from './lock-screen';
import { type Theme, ThemeContext } from './look';
import { leaveNotes } from './notes';
import { forgetPhone } from './phone';
import { forgetPlaces } from './places';
import { nameChannel } from './push';
import { ServerScreen } from './server-screen';
import { readSaved, type Saved, save } from './settings';
import { SignInScreen, useSignInAsk } from './sign-in-screen';
import { allowTurning } from './turn';
import { forgetWatch } from './watch-link';
import { startWidget, tellWidgets } from './widget';

// The app shows the server's own web screens. Its own screens are only for choosing the server.
void SplashScreen.preventAutoHideAsync();
SplashScreen.setOptions({ fade: true, duration: 200 });
// A page that takes longer than this shows by itself that it is loading; one of an older server never says it is there.
const SHOWN_MS = 3_000;

// Beside a page in full screen: `--stage` in apps/web/src/styles.css.
const DARK = { light: clarity.colors.light.ink, dark: clarity.colors.dark.canvas };

type Shown = 'server' | 'enter' | 'unreachable';

export function App() {
  const system = useColorScheme() === 'dark' ? 'dark' : 'light';
  const [saved, setSaved] = useState(readSaved);
  // Asked before the first page opens, behind the picture that iOS shows meanwhile.
  const [start, setStart] = useState<{ path: string | null } | null>(null);
  useEffect(() => {
    void startWidget().then((path) => setStart({ path }));
  }, []);
  const theme = saved.theme ?? system;
  const language = shownLanguage(saved.language);
  if (!start) return null;
  return (
    <ThemeContext value={theme}>
      <LanguageContext value={language}>
        <SafeAreaProvider>
          <Shell
            start={start.path}
            saved={saved}
            onSave={(change) =>
              setSaved((before) => {
                const next = { ...before, ...change };
                save(next);
                return next;
              })
            }
            theme={theme}
          />
        </SafeAreaProvider>
      </LanguageContext>
    </ThemeContext>
  );
}

function Shell({
  start,
  saved,
  onSave,
  theme,
}: {
  start: string | null;
  saved: Saved;
  onSave: (change: Partial<Saved>) => void;
  theme: Theme;
}) {
  const { canvas } = clarity.colors[theme];
  // On an iPad, a window's own buttons lie over its corner: the page begins under them.
  const insets = useSafeAreaInsets(
    Platform.OS === 'ios' && Platform.isPad ? { cornerAdaptation: 'vertical' } : undefined,
  );
  const typing = useKeyboardOpen();
  const [shown, setShown] = useState<Shown>(saved.server ? 'server' : 'enter');
  const [canCancel, setCanCancel] = useState(false);
  const [open, setOpen] = useState(() => start ?? startAction());
  const [makesRoom, setMakesRoom] = useState(false);
  const [fills, setFills] = useState(false);
  const [beside, setBeside] = useState(false);
  const [lightClock, setLightClock] = useState(false);
  const [full, setFull] = useState(false);
  const [ask, endAsk] = useSignInAsk();
  const { locked, covered, open: unlocked } = useLock(saved.lock);
  const { server } = saved;
  const language = use(LanguageContext);
  const { news, answers } = useTexts().mobile;

  // What shows notifications while the app is closed.
  useEffect(() => {
    if (Platform.OS === 'android') nameChannel(news.channel);
    else void tellExtension(language).catch(() => {});
    void nameAnswers(answers).catch(() => {});
  }, [language, news, answers]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the widgets are also in the language.
  useEffect(() => {
    void tellWidgets(saved.lock).catch(() => {});
  }, [saved.lock, language]);

  useEffect(() => {
    if (shown !== 'server' || ask || locked) void SplashScreen.hideAsync();
  }, [shown, ask, locked]);

  // The page's full screen.
  const wide = full && shown === 'server' && !ask && !locked;
  // Phones are locked upright outside it, except an iPhone Duo: opened, the locked app would lie on its side. Its
  // screens, folded or open, are much wider than other iPhones' (0.56 at most).
  const { width, height } = useWindowDimensions();
  const duo = Platform.OS === 'ios' && Math.min(width, height) / Math.max(width, height) > 0.6;
  useEffect(() => {
    void allowTurning(wide || duo);
  }, [wide, duo]);

  const edges = {
    paddingTop: insets.top,
    paddingLeft: insets.left,
    paddingRight: insets.right,
    // The keyboard covers the phone's bottom edge.
    paddingBottom: typing && !(shown === 'server' && makesRoom) ? 0 : insets.bottom,
  };

  // Over the page its header decides; the app's own screens are as the theme.
  const onPage = shown === 'server' && fills && !ask && !locked && !covered;

  // An iPhone Duo keeps its clock in a strip on the right: the page has it for its buttons.
  // An iPhone on its side has its camera there, or an empty strip: the page stays beside them.
  const right = Platform.OS === 'ios' && !wide ? insets.right : 0;
  const whole = shown === 'server' &&
    fills && { paddingTop: 0, paddingBottom: 0, ...(beside && right && { paddingRight: 0 }) };

  return (
    // The app's own direction, as the phone may be in another language. The page in the web view has its own.
    <View
      style={{
        flex: 1,
        backgroundColor: wide ? DARK[theme] : canvas,
        direction: language === 'ar' ? 'rtl' : 'ltr',
        ...edges,
        ...whole,
      }}
    >
      <StatusBar
        hidden={wide}
        barStyle={theme === 'dark' || (lightClock && onPage) ? 'light-content' : 'dark-content'}
      />
      {/* Android's screen reader stays out of what the lock covers; the iPhone's knows it from the cover itself. */}
      <View style={{ flex: 1 }} importantForAccessibility={locked || covered ? 'no-hide-descendants' : 'auto'}>
        {shown === 'server' && server ? (
          <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" enabled={!makesRoom}>
            <ServerScreen
              server={server}
              open={open}
              makesRoom={makesRoom}
              onMakesRoom={() => setMakesRoom(true)}
              edges={{ top: edges.paddingTop, bottom: edges.paddingBottom, right }}
              fills={fills}
              onFills={(right) => {
                setFills(true);
                setBeside(right);
              }}
              onShown={() => void SplashScreen.hideAsync()}
              onArrived={() => {
                setTimeout(() => void SplashScreen.hideAsync(), SHOWN_MS);
                // The code that led there is used up.
                setOpen(null);
              }}
              onUnreachable={() => setShown('unreachable')}
              onChangeServer={() => {
                setCanCancel(true);
                setShown('enter');
              }}
              onTheme={(theme) => {
                if (theme !== saved.theme) onSave({ theme });
              }}
              onLightClock={setLightClock}
              onFull={setFull}
              lock={saved.lock}
              onLock={(lock) => onSave({ lock })}
              locked={locked}
              watchClosed={locked || covered || !!ask}
              onLanguage={(language) => {
                if (language !== saved.language) onSave({ language });
              }}
            />
          </KeyboardAvoidingView>
        ) : shown === 'unreachable' && server ? (
          <UnreachableScreen
            server={server}
            onRetry={() => setShown('server')}
            onChange={() => {
              setCanCancel(false);
              setShown('enter');
            }}
          />
        ) : (
          <ConnectScreen
            current={server}
            onConnect={async (next, page) => {
              if (next !== server) {
                if (!(await leaveNotes())) return;
                forgetWatch();
                void forgetPhone();
                void forgetPlaces().catch(() => {});
                void offerActions([]);
                void acceptHome(null);
                // A notification of the old server has no page here.
                Notifications.clearLastNotificationResponse();
              }
              onSave({ server: next });
              setMakesRoom(false);
              setFills(false);
              setBeside(false);
              setFull(false);
              setOpen(page);
              setShown('server');
            }}
            onCancel={server ? () => setShown(canCancel ? 'server' : 'unreachable') : undefined}
          />
        )}
      </View>
      {ask && !locked && (
        <View style={[StyleSheet.absoluteFill, edges, { backgroundColor: canvas }]} accessibilityViewIsModal>
          <SignInScreen key={ask.id} ask={ask} onDone={endAsk} />
        </View>
      )}
      {(locked || covered) && (
        <View style={[StyleSheet.absoluteFill, edges, { backgroundColor: canvas }]} accessibilityViewIsModal>
          {locked && <LockScreen onOpen={unlocked} />}
        </View>
      )}
    </View>
  );
}

function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    // iOS says it before the keyboard moves, Android only after.
    const [show, hide] =
      Platform.OS === 'ios'
        ? (['keyboardWillShow', 'keyboardWillHide'] as const)
        : (['keyboardDidShow', 'keyboardDidHide'] as const);
    const listeners = [
      Keyboard.addListener(show, () => setOpen(true)),
      Keyboard.addListener(hide, () => setOpen(false)),
    ];
    return () => {
      for (const listener of listeners) listener.remove();
    };
  }, []);
  return open;
}
