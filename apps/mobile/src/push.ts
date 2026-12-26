import type { PhoneNews } from '@app/contracts';
import Constants from 'expo-constants';
import { File, Paths } from 'expo-file-system';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';
import { type Answer, followAnswers, sendAnswer, UNSENT, withData } from './answers';
import { textsNow } from './language';
import { isChatPath } from './messages';
import { newsWords, pushWords } from './news-words';
import { askServer, type Phone, readPhone } from './phone';

// Yana Cloud's push relay. It turns this phone's push token into one that only works for this Yana server, so the
// server never has the phone's own.
const RELAY = 'https://push.yana-assistants.com/v1/register';
const CHANNEL = 'news';
// Requests that are answered on the notification. Not on a locked screen, where Android would let anyone answer.
const REQUESTS = 'requests';
const TASK = 'yana-news';
// Without a token in this time the server still gets to know the phone, for its places; the next time tries again.
const TOKEN_MS = 10_000;

// While Yana is open on the phone, its own screens show what is new.
Notifications.setNotificationHandler({
  handleNotification: async ({ request }) => {
    // Except that an answer on a notification was not sent.
    const unsent = request.identifier.startsWith(UNSENT);
    return { shouldShowBanner: unsent, shouldShowList: unsent, shouldPlaySound: false, shouldSetBadge: true };
  },
});

// Android: a push is data only, and the app writes the notification. On iOS the notification extension does
// (plugins/notification-service), as iOS does not start the app for a push.
if (Platform.OS === 'android') {
  nameChannels(textsNow().mobile.news);
  TaskManager.defineTask<Notifications.NotificationTaskPayload>(TASK, async ({ data }) => {
    if ('actionIdentifier' in data) await sendAnswer(withData(data), tellUnsent);
    else if ('data' in data) await show(messageOf(data.data));
  });
  followAnswers(tellUnsent);
  void Notifications.registerTaskAsync(TASK).catch(() => {});
}

// The names of Yana's notifications in Android's settings. Given again, they change.
export function nameChannels({ channel, requests }: { channel: string; requests: string }): void {
  const importance = Notifications.AndroidImportance.HIGH;
  void Notifications.setNotificationChannelAsync(CHANNEL, { name: channel, importance });
  void Notifications.setNotificationChannelAsync(REQUESTS, {
    name: requests,
    importance,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.SECRET,
  });
}

// `message`: what it is news of; none for a question that only the app can show. `assistant`: whom it is from.
type Push = { kind: string; message: string | null; assistant: string | null };

function messageOf(data: Record<string, unknown>): Push | null {
  try {
    const body =
      typeof data.body === 'string' ? data.body : (JSON.parse(String(data.dataString)) as { body: string }).body;
    const { kind, ids } = JSON.parse(body) as { kind?: unknown; ids?: { message?: unknown; assistant?: unknown } };
    return typeof kind === 'string' && kind !== 'badge'
      ? {
          kind,
          message: typeof ids?.message === 'string' ? ids.message : null,
          assistant: typeof ids?.assistant === 'string' ? ids.assistant : null,
        }
      : null;
  } catch {
    return null;
  }
}

async function show(push: Push | null) {
  const phone = await readPhone();
  if (!push || !phone) return;
  const { desktop, mobile } = textsNow();
  const words = pushWords(desktop.news, mobile.news);
  // Without an answer the notification says only what kind of news there is.
  const answer = push.message === null ? Promise.reject() : askServer(phone, 'GET', `/api/phone/news/${push.message}`);
  const [news, image] = await Promise.all([
    answer.then(
      (answer) => answer as PhoneNews,
      () => null,
    ),
    push.assistant === null ? null : pictureOf(phone, push.assistant),
  ]);
  const text = news
    ? newsWords(words, news)
    : { title: words[push.kind as keyof typeof words] ?? words.someone, body: '' };
  await Notifications.scheduleNotificationAsync({
    // A newer one about the same message replaces it.
    identifier: push.message ?? push.kind,
    // With the assistant's picture; the small icon is always Yana's (app.config.ts).
    content: {
      ...text,
      data: { path: news?.path, message: push.message, approval: news?.approval },
      ...(news?.answers && { categoryIdentifier: news.answers }),
      ...(image && { image }),
    },
    trigger: { channelId: news?.answers === 'approval' ? REQUESTS : CHANNEL },
  });
}

// With what the person wrote, so that it is not lost, and the same buttons to try again. A request is answered in the
// chat then: it may have ended, and its words are no longer here to read.
async function tellUnsent({ request }: Notifications.Notification, { kind, body }: Answer) {
  const { data, categoryIdentifier } = request.content;
  const words = textsNow().mobile.news;
  const text = {
    reply: { title: words.unsent, body: String(body.text) },
    snooze: { title: words.notSnoozed, body: words.notSnoozedText },
    approval: { title: words.notAnswered, body: words.notAnsweredText },
  }[kind];
  await Notifications.scheduleNotificationAsync({
    identifier: `${UNSENT}-${Date.now()}`,
    content: {
      ...text,
      data: data ?? {},
      ...(kind !== 'approval' && categoryIdentifier && { categoryIdentifier }),
    },
    trigger: { channelId: CHANNEL },
  });
}

// The assistant's picture as a file, which is how Android's notifications take one. None: only Yana's icon.
async function pictureOf(phone: Phone, assistant: string): Promise<string | null> {
  try {
    const file = await File.downloadFileAsync(
      `${phone.server}/api/phone/assistants/${assistant}/picture`,
      new File(Paths.cache, `assistant-${assistant}`),
      { headers: { authorization: `Bearer ${phone.secret}` }, idempotent: true },
    );
    return file.uri;
  } catch {
    return null;
  }
}

// What this phone's Yana server needs to send it notifications; null when the person does not allow them, or when the
// phone cannot get them now. Asks the person once; the phone remembers the answer.
export async function pushToken(server: string): Promise<string | null> {
  try {
    let allowed = await Notifications.getPermissionsAsync();
    if (!allowed.granted && allowed.canAskAgain) allowed = await Notifications.requestPermissionsAsync();
    if (!allowed.granted) return null;
    const stop = AbortSignal.timeout(TOKEN_MS);
    const { data: token } = await Promise.race([
      Notifications.getDevicePushTokenAsync(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('No push token')), TOKEN_MS)),
    ]);
    // Which of Apple's two push services this build belongs to (app.config.ts).
    const environment = Platform.OS === 'ios' && Constants.expoConfig?.extra?.apns;
    const response = await fetch(RELAY, {
      method: 'POST',
      signal: stop,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform: Platform.OS, token, install: server, ...(environment && { environment }) }),
    });
    const { relayToken } = (await response.json()) as { relayToken?: unknown };
    return typeof relayToken === 'string' ? relayToken : null;
  } catch {
    return null;
  }
}

// Where in Yana a tapped notification leads.
export function pathOf(response: Notifications.NotificationResponse): string | null {
  // An answer on the notification leads nowhere.
  if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return null;
  const { path } = response.notification.request.content.data ?? {};
  return isChatPath(path) ? path : null;
}
