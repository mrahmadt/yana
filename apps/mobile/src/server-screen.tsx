import Constants from 'expo-constants';
import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import * as Notifications from 'expo-notifications';
import { shareAsync } from 'expo-sharing';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  BackHandler,
  Dimensions,
  Keyboard,
  Linking,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { LANGUAGES, type Language } from '../../../packages/contracts/src/languages';
import { linkTarget, serverOrigin } from '../../desktop/src/rules';
import { speechLanguages, useDictation } from './dictation';
import { acceptHome, onNetwork } from './home-direct';
import { offerActions, onAction } from './icon-actions';
import { textsNow } from './language';
import { useLook } from './look';
import { readDownload, readFile, readIconActions, readMessage } from './messages';
import { leaveNotes } from './notes';
import { pageScript } from './page-script';
import { savePhone } from './phone';
import { allowPlaces, followPlaces, here, placesStatus } from './places';
import { pathOf, pushToken, tapOf } from './push';
import { recentPhoto, recentPhotos } from './recent-photos';
import { endShare, isShared, newShare, readShared, SHARE_PATH, sharedFile } from './shares';
import { unlock } from './sign-in-screen';
import { Downloading } from './ui';
import { isWatchCall, watchBridge } from './watch-link';
import { onWidget, reloadWidgets } from './widget';

const ANSWER_MS = 10_000;

// The web screens of the person's own server. The view stays on that server; any other link opens in the phone's
// browser, and what the page may ask of the app is the list in `onMessage`.
export function ServerScreen({
  server,
  open,
  onArrived,
  onShown,
  onUnreachable,
  onChangeServer,
  onTheme,
  onLightClock,
  onFull,
  lock,
  onLock,
  locked,
  watchClosed,
  onLanguage,
  makesRoom,
  onMakesRoom,
  edges,
  fills,
  onFills,
}: {
  server: string;
  // The page to begin with: where a QR code or the app's icon led.
  open: string | null;
  // The server answered with its page.
  onArrived: () => void;
  // The page has something to show, not only that it is loading.
  onShown: () => void;
  onUnreachable: () => void;
  onChangeServer: () => void;
  onTheme: (theme: 'light' | 'dark' | null) => void;
  // The page's dark header is under the clock.
  onLightClock: (on: boolean) => void;
  onFull: (full: boolean) => void;
  lock: boolean;
  onLock: (on: boolean) => void;
  // The lock stands over the page now.
  locked: boolean;
  // Also while a sign-in request or the privacy cover stands over the page.
  watchClosed: boolean;
  onLanguage: (language: Language) => void;
  // iPhone: the page makes room for the keyboard by itself. A page from before that does not say so.
  makesRoom: boolean;
  onMakesRoom: () => void;
  // What the clock and the home bar cover. `fills`: the page goes behind them. One from before does not say so.
  edges: { top: number; bottom: number; right: number };
  fills: boolean;
  // `right`: the page also goes behind what is on the right, as on an iPhone Duo.
  onFills: (right: boolean) => void;
}) {
  const { colors } = useLook();
  const web = useRef<WebView<object>>(null);
  const watch = useMemo(() => watchBridge(server), [server]);
  const page = useRef(0);
  useEffect(() => {
    if (!watch || watchClosed) return;
    return watch.open(() => {
      web.current?.injectJavaScript(
        `if (location.origin === ${JSON.stringify(server)}) window.dispatchEvent(new Event('yana-watch')); true;`,
      );
    });
  }, [watch, watchClosed, server]);
  const canGoBack = useRef(false);
  const [arriving, setArriving] = useState(0);
  const [backSwipe, setBackSwipe] = useState(true);
  const [key] = useState(randomUUID);
  // An address that nothing answers at, such as one at home from elsewhere, keeps a web view waiting for a minute.
  const arrived = useRef(false);
  const arrive = () => {
    if (arrived.current) return;
    arrived.current = true;
    onArrived();
  };
  const unreachable = useRef(onUnreachable);
  unreachable.current = onUnreachable;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    // Counted while the person looks: an answer on a notification starts the app behind the others, and it sleeps there.
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!arrived.current && AppState.currentState === 'active') unreachable.current();
      }, ANSWER_MS);
    };
    wait();
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') wait();
    });
    return () => {
      clearTimeout(timer);
      listener.remove();
    };
  }, []);
  const { fontScale } = useWindowDimensions();
  const textSize = Platform.OS === 'ios' ? fontScale : null;
  const script = useMemo(() => {
    const version = Constants.expoConfig?.version ?? '';
    return pageScript({ key, platform: Platform.OS, version, textSize });
  }, [key, textSize]);
  // The person changed it in the phone's settings: the page that is open follows.
  useEffect(() => {
    if (textSize === null) return;
    web.current?.injectJavaScript(
      `if (window.yanaPhone) { window.yanaPhone.textSize = ${textSize}; window.dispatchEvent(new Event('yana-text-size')); } true;`,
    );
  }, [textSize]);

  useEffect(() => {
    // The page says whether it closed something; if not, one page back, and from the first page out of the app.
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      web.current?.injectJavaScript(
        `window.yanaPhone && !window.yanaPhone.back() && window.yanaPhone.call('back'); true;`,
      );
      return true;
    });
    return () => listener.remove();
  }, []);

  // A place may have been saved meanwhile, by an assistant or on a computer, also for a routine that starts there.
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state !== 'inactive') void followPlaces({ again: false }).catch(() => {});
    });
    return () => listener.remove();
  }, []);

  const go = useCallback((path: string) => {
    web.current?.injectJavaScript(`window.yanaPhone && window.yanaPhone.go(${JSON.stringify(path)}); true;`);
  }, []);

  // A tapped notification opens its page: as the first one when it started the app.
  const [start] = useState(() => newTap());
  const [first] = useState(() => (isShared() ? SHARE_PATH : (open ?? (start && pathOf(start)) ?? '')));
  const started = useRef(false);
  const follow = useCallback(() => {
    // Until there is a page to tell, the tap waits: the phone keeps the last one.
    const tapped = started.current ? newTap() : null;
    if (!tapped) return;
    opened = tapOf(tapped);
    const path = pathOf(tapped);
    if (path) go(path);
  }, [go]);
  useEffect(() => {
    // Not the library's hook: it passes over a later notification with the same id.
    const listener = Notifications.addNotificationResponseReceivedListener(follow);
    return () => listener.remove();
  }, [follow]);
  const begin = () => {
    if (started.current) return;
    started.current = true;
    if (start) opened = tapOf(start);
    follow();
  };
  useEffect(() => {
    const listener = onAction(go);
    return () => listener.remove();
  }, [go]);

  useEffect(() => {
    const listener = onWidget(go);
    return () => listener.remove();
  }, [go]);

  // What the person read here no longer waits.
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'background') void reloadWidgets();
    });
    return () => listener.remove();
  }, []);

  // Which way to the server is best has to be found out again (apps/web/src/direct.ts).
  useEffect(() => {
    const listener = onNetwork(() => {
      web.current?.injectJavaScript(`window.dispatchEvent(new Event('online')); true;`);
    });
    return () => listener?.remove();
  }, []);

  // Shared from another app while this one was open behind it.
  useEffect(() => {
    newShare();
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active' && newShare()) go(SHARE_PATH);
    });
    return () => listener.remove();
  }, [go]);

  const dictation = useDictation(
    useCallback((news) => {
      const event = `new CustomEvent('yana-voice', { detail: ${JSON.stringify(news)} })`;
      web.current?.injectJavaScript(`window.dispatchEvent(${event}); true;`);
    }, []),
  );

  // Under the lock nothing is typed or said: the page lets go of the keyboard, and voice typing from the app's icon
  // begins once the person has unlocked.
  const waiting = useRef<(() => void)[]>([]);
  const isLocked = useRef(locked);
  useEffect(() => {
    isLocked.current = locked;
    if (locked) web.current?.injectJavaScript('document.activeElement?.blur(); true;');
    else for (const begin of waiting.current.splice(0)) begin();
  }, [locked]);

  const { bottom } = useSafeAreaInsets();
  useEffect(() => {
    if (!makesRoom) return;
    const tell = (height: number, duration: number) => {
      const event = `new CustomEvent('yana-keyboard', { detail: ${JSON.stringify({ height, duration })} })`;
      web.current?.injectJavaScript(`window.dispatchEvent(${event}); true;`);
    };
    const listeners = [
      Keyboard.addListener('keyboardWillChangeFrame', ({ endCoordinates, duration }) => {
        // The keyboard's place is told from the top of the app's window, which on an iPad can be a small one.
        // A page that does not fill the screen ends above the phone's bottom edge already.
        const under = fills ? 0 : bottom;
        // An iPad's small keyboard floats over the page, which keeps its size.
        const floats = endCoordinates.width < Dimensions.get('screen').width;
        const covered = Dimensions.get('window').height - endCoordinates.screenY - under;
        tell(floats ? 0 : Math.max(0, covered), duration);
      }),
      Keyboard.addListener('keyboardWillHide', ({ duration }) => tell(0, duration)),
    ];
    return () => {
      for (const listener of listeners) listener.remove();
    };
  }, [makesRoom, bottom, fills]);

  const { top: edgeTop, bottom: edgeBottom, right: edgeRight } = edges;
  useEffect(() => {
    if (!fills) return;
    const detail = { top: edgeTop, bottom: edgeBottom, right: edgeRight };
    const event = `new CustomEvent('yana-edges', { detail: ${JSON.stringify(detail)} })`;
    web.current?.injectJavaScript(`window.dispatchEvent(${event}); true;`);
  }, [fills, edgeTop, edgeBottom, edgeRight]);

  const outside = (address: string) => {
    if (linkTarget(address, server) !== 'refuse') void Linking.openURL(address).catch(() => {});
  };

  const answer = (id: number | null, ok: boolean, value: unknown, watchPage: number | null) => {
    if (id === null || (watchPage !== null && watchPage !== page.current)) return;
    const guard = watchPage === null ? '' : `location.origin === ${JSON.stringify(server)} && `;
    const json = JSON.stringify(value ?? null);
    web.current?.injectJavaScript(`${guard}window.yanaPhone && window.yanaPhone.answer(${id}, ${ok}, ${json}); true;`);
  };

  const run = async (name: string, args: unknown): Promise<unknown> => {
    switch (name) {
      case 'theme':
        return onTheme(args === 'light' || args === 'dark' ? args : null);
      case 'language': {
        // One that this version of the app does not have changes nothing.
        const language = LANGUAGES.find((each) => each === args);
        return language && onLanguage(language);
      }
      case 'open':
        return typeof args === 'string' ? outside(args) : undefined;
      case 'file': {
        const file = readFile(args);
        return file ? shareFile(file) : undefined;
      }
      case 'download': {
        const wanted = readDownload(args);
        return wanted ? download(server, wanted, (change) => setArriving((count) => count + change)) : undefined;
      }
      case 'file-failed':
        return Alert.alert(textsNow().mobile.downloadFailed);
      case 'back':
        return canGoBack.current ? web.current?.goBack() : BackHandler.exitApp();
      case 'register':
        return { platform: Platform.OS, relayToken: await pushToken(server) };
      case 'registered': {
        const { secret, person } = args as { secret: string; person?: string };
        watch?.registered(person);
        await savePhone({ server, secret, person });
        void followPlaces().catch(() => {});
        return null;
      }
      case 'places-status':
        return placesStatus();
      case 'places-allow':
        return allowPlaces();
      case 'places-changed':
        await followPlaces();
        return null;
      case 'here':
        return here();
      case 'approve-allow':
        return { problem: await unlock(textsNow().mobile.signIn.turnOn) };
      case 'lock':
        return { on: lock };
      case 'lock-set': {
        const problem = await unlock(textsNow().mobile.lock.unlock);
        if (!problem) onLock(args === true);
        return { problem };
      }
      case 'voice-start':
        if (isLocked.current) await new Promise<void>((resolve) => waiting.current.push(resolve));
        return dictation.start(args as Parameters<typeof dictation.start>[0]);
      case 'voice-finish':
        return dictation.finish();
      case 'voice-cancel':
        return dictation.cancel();
      case 'voice-languages':
        return speechLanguages();
      case 'back-swipe':
        return setBackSwipe(args !== false);
      case 'haptic':
        return tap(args);
      case 'keyboard':
        return onMakesRoom();
      case 'edges':
        onFills((args as { right?: boolean } | null)?.right === true);
        return edges;
      // The page starts again: what it was listening to is over, and it asks for the edge and the clock again. Not from
      // onLoadStart, which Android also sends for each step inside the page.
      case 'started':
        page.current++;
        watch?.started();
        setBackSwipe(true);
        onLightClock(false);
        onFull(false);
        return dictation.cancel();
      case 'light-clock':
        return onLightClock(args === true);
      case 'full-screen':
        return onFull(args === true);
      case 'icon-actions':
        return offerActions(readIconActions(args));
      case 'direct':
        return acceptHome(args);
      case 'shown':
        return onShown();
      case 'shared':
        return readShared();
      case 'shared-file':
        return sharedFile(args);
      case 'shared-done':
        return endShare();
      case 'recent-photos':
        return recentPhotos();
      case 'recent-photo':
        return recentPhoto(args);
      case 'settings':
        return Linking.openSettings();
      case 'leave': {
        const before = page.current;
        if (!(await leaveNotes())) return false;
        if (before === page.current) watch?.leave();
        return true;
      }
      case 'change-server':
        return onChangeServer();
      default:
        if (watch && isWatchCall(name)) return watch.call(name, args);
        throw new Error(`This version of the app does not know ${name}`);
    }
  };

  return (
    <>
      {/* The library's types need the extra props named: without `<object>` every prop is refused. */}
      <WebView<object>
        ref={web}
        source={{ uri: `${server}${first}` }}
        style={{ flex: 1, backgroundColor: colors.canvas }}
        injectedJavaScriptBeforeContentLoaded={script}
        injectedJavaScript={script}
        onMessage={(event) => {
          // Another site can get into the view for a moment (page-script.ts): the app does nothing for it.
          if (linkTarget(event.nativeEvent.url, server) !== 'yana') return;
          const message = readMessage(event.nativeEvent.data, key);
          if (!message) return;
          arrive();
          begin();
          // A new page starts counting calls from one again.
          const watchPage = watch && isWatchCall(message.name) ? page.current : null;
          if (watchPage !== null && serverOrigin(event.nativeEvent.url) !== server) return;
          run(message.name, message.args).then(
            (value) => answer(message.id, true, value, watchPage),
            (error: unknown) =>
              answer(message.id, false, error instanceof Error ? error.message : String(error), watchPage),
          );
        }}
        // Also after an error, which then has a code: nothing arrived, and the page to open is still wanted.
        onLoadEnd={({ nativeEvent }) => 'code' in nativeEvent || arrive()}
        onNavigationStateChange={(state) => {
          canGoBack.current = state.canGoBack;
        }}
        onError={onUnreachable}
        // A proxy or Yana Cloud answers for a server that is off.
        onHttpError={({ nativeEvent }) => {
          if (nativeEvent.statusCode >= 502 && nativeEvent.statusCode <= 504) {
            // The page that it led to was not there: it is still wanted.
            if (start && opened === tapOf(start)) opened = '';
            onUnreachable();
          }
        }}
        // The system ended the page to free memory: it loads again.
        onContentProcessDidTerminate={() => web.current?.reload()}
        onRenderProcessGone={() => web.current?.reload()}
        // A frame that gets its page as text, as the preview of an HTML file, has the address about:srcdoc. The library
        // refuses an address that is not listed here before the app is asked, and the frame stays empty.
        originWhitelist={['http://*', 'https://*', 'about:srcdoc']}
        onShouldStartLoadWithRequest={(request) => {
          if (!request.isTopFrame || linkTarget(request.url, server) === 'yana') return true;
          outside(request.url);
          return false;
        }}
        // The server's own page may use the microphone and camera once the phone allows them to Yana; a frame of another
        // site may not.
        mediaCapturePermissionGrantType="grantIfSameHostElseDeny"
        sharedCookiesEnabled
        allowsInlineMediaPlayback
        // Android: the full-screen button of a video, which the phone closes on Back. An iPhone has it by itself.
        allowsFullscreenVideo
        mediaPlaybackRequiresUserAction={false}
        setSupportMultipleWindows={false}
        allowsBackForwardNavigationGestures={backSwipe}
        hideKeyboardAccessoryView
        // The web view would move the page for the keyboard as well, and the page jumps.
        removeIosKeyboardObserver
        overScrollMode="never"
        bounces={false}
      />
      {arriving > 0 && <Downloading room={fills ? edgeBottom : 0} />}
    </>
  );
}

// The last tap on a notification whose page was opened. Kept beyond the screen, which goes while the person looks at
// another server's address.
let opened = '';
const newTap = () => {
  const last = Notifications.getLastNotificationResponse();
  return last && tapOf(last) !== opened ? last : null;
};

// Not every phone can, and then nothing happens.
const tap = (kind: unknown) =>
  (kind === 'select'
    ? Haptics.selectionAsync()
    : kind === 'success'
      ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      : Haptics.impactAsync(Haptics.ImpactFeedbackStyle[kind === 'medium' ? 'Medium' : 'Light'])
  ).catch(() => {});

let downloads = 0;
let sharing: Promise<void> = Promise.resolve();

// A file of any size: from the server to the phone's disk, then to the share sheet. Those before it are no longer
// needed, and go, but not while another one still arrives or is being shared.
async function download(
  server: string,
  { name, link }: { name: string; link: string },
  arriving: (change: 1 | -1) => void,
) {
  downloads += 1;
  try {
    const all = new Directory(Paths.cache, 'downloads');
    if (downloads === 1 && all.exists) all.delete();
    const folder = new Directory(all, link);
    folder.create({ intermediates: true });
    arriving(1);
    const file = await File.downloadFileAsync(`${server}/api/downloads/${link}`, new File(folder, name)).finally(() =>
      arriving(-1),
    );
    // One share sheet after the other: Android refuses a second one.
    sharing = sharing.catch(() => {}).then(() => shareAsync(file.uri, { dialogTitle: name }));
    await sharing;
  } catch {
    Alert.alert(textsNow().mobile.downloadFailed);
  } finally {
    downloads -= 1;
  }
}

async function shareFile({ name, type, data }: { name: string; type: string; data: string }) {
  const file = new File(Paths.cache, name);
  file.writeSync(data, { encoding: 'base64' });
  await shareAsync(file.uri, { mimeType: type || undefined, dialogTitle: name });
}
