import type { PhoneIdeas, PhoneNews } from '@app/contracts';
import Constants from 'expo-constants';
import { File, Paths } from 'expo-file-system';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';
import { type Answer, followAnswers, sendAnswer, UNSENT, withData } from './answers';
import { textsNow } from './language';
import { isChatPath } from './messages';
import { newsWords, pushWords } from './news-words';
import { askServer, type Phone, readPhone, ServerRefused } from './phone';
import { reloadWidgets } from './widget';

// Yana Cloud's push relay. It turns this phone's push token into one that only works for this Yana server, so the
// server never has the phone's own.
const RELAY = 'https://push.yana-assistants.com/v1/register';
const CHANNEL = 'news';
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
  nameChannel(textsNow().mobile.news.channel);
  TaskManager.defineTask<Notifications.NotificationTaskPayload>(TASK, async ({ data }) => {
    if ('actionIdentifier' in data) await sendAnswer(withData(data), tellUnsent);
    // A push without news too: something was read elsewhere.
    else if ('data' in data) await Promise.all([show(messageOf(data.data)), reloadWidgets()]);
  });
  followAnswers(tellUnsent);
  void Notifications.registerTaskAsync(TASK).catch(() => {});
}

// The name of Yana's notifications in Android's settings. Given again, it changes.
export function nameChannel(name: string): void {
  void Notifications.setNotificationChannelAsync(CHANNEL, {
    name,
    importance: Notifications.AndroidImportance.HIGH,
  });
}

// `message`: what it is news of; none for a question that only the app can show. `assistant`: whom it is from. `space`:
// where the new ideas are.
type Push = { kind: string; message: string | null; assistant: string | null; space: string | null };

function messageOf(data: Record<string, unknown>): Push | null {
  try {
    const body =
      typeof data.body === 'string' ? data.body : (JSON.parse(String(data.dataString)) as { body: string }).body;
    const { kind, ids } = JSON.parse(body) as {
      kind?: unknown;
      ids?: { message?: unknown; assistant?: unknown; space?: unknown };
    };
    return typeof kind === 'string' && kind !== 'badge'
      ? {
          kind,
          message: typeof ids?.message === 'string' ? ids.message : null,
          assistant: typeof ids?.assistant === 'string' ? ids.assistant : null,
          space: typeof ids?.space === 'string' ? ids.space : null,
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
  const about = push.message ? `news/${push.message}` : push.space && `ideas/${push.space}`;
  const answer = about ? askServer(phone, 'GET', `/api/phone/${about}`) : Promise.reject();
  // The person has seen the ideas meanwhile, as when the phone was offline.
  let seen = false;
  const [news, image] = await Promise.all([
    answer.then(
      (answer) => answer as PhoneNews | PhoneIdeas,
      (cause) => {
        seen = push.space !== null && cause instanceof ServerRefused && cause.status === 404;
        return null;
      },
    ),
    push.assistant === null ? null : pictureOf(phone, push.assistant),
  ]);
  if (seen) return;
  const chat = news && news.kind !== 'ideas' ? news : null;
  const text = news
    ? newsWords(words, news)
    : { title: words[push.kind as keyof typeof words] ?? words.someone, body: '' };
  await Notifications.scheduleNotificationAsync({
    // A newer one about the same message, or the ideas of the same space, replaces it.
    identifier: push.message ?? push.space ?? push.kind,
    // With the assistant's picture; the small icon is always Yana's (app.config.ts).
    content: {
      ...text,
      data: { path: news?.path ?? (push.space ? ideasOf(push.space) : undefined), message: push.message },
      // Not for a request: Android shows the buttons beside its first line only, before the person can read the rest.
      ...(chat?.answers && chat.answers !== 'approval' && { categoryIdentifier: chat.answers }),
      ...(image && { image }),
      ...(chat?.quiet && { sound: false }),
    },
    trigger: { channelId: CHANNEL },
  });
}

// With what the person wrote, so that it is not lost, and the same buttons to try again.
async function tellUnsent({ request }: Notifications.Notification, { kind, body }: Answer) {
  const { data, categoryIdentifier } = request.content;
  const words = textsNow().mobile.news;
  const text =
    kind === 'reply'
      ? { title: words.unsent, body: String(body.text) }
      : { title: words.notSnoozed, body: words.notSnoozedText };
  await Notifications.scheduleNotificationAsync({
    identifier: `${UNSENT}-${Date.now()}`,
    content: {
      ...text,
      data: data ?? {},
      ...(categoryIdentifier && { categoryIdentifier }),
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

// One tap: a later notification about the same thing has the same id, and another date.
export const tapOf = ({ notification }: Notifications.NotificationResponse): string =>
  `${notification.request.identifier} ${notification.date}`;

// Where in Yana a tapped notification leads.
export function pathOf(response: Notifications.NotificationResponse): string | null {
  // An answer on the notification leads nowhere.
  if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return null;
  const { path, ids } = response.notification.request.content.data ?? {};
  if (isChatPath(path)) return path;
  // An iPhone's push of new ideas that the extension did not get to.
  const space = (ids as { space?: unknown } | undefined)?.space;
  return typeof space === 'string' ? ideasOf(space) : null;
}

const ideasOf = (space: string) => `/s/${space}/ideas`;
