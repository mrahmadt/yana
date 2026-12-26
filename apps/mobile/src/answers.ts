import * as Notifications from 'expo-notifications';
import { AppState, Platform } from 'react-native';
import type en from '../../web/src/locales/en.json';
import { askServer, readPhone } from './phone';

// Answering on a notification: Reply to an assistant, Snooze on a reminder, and, on an iPhone, yes or no to a request.

const SNOOZE = ['10m', '1h', 'tomorrow'] as const;
export const UNSENT = 'unsent';

// The buttons, by `answers` of PhoneNews. The phone keeps them while the app is closed. On a locked iPhone they ask for
// Face ID or the passcode first; Android itself asks before a reply.
export async function nameAnswers(texts: (typeof en)['mobile']['answers']): Promise<void> {
  const options = { opensAppToForeground: false, isAuthenticationRequired: true };
  const textInput = { submitButtonTitle: texts.send, placeholder: texts.hint };
  // One after the other: at once, the library loses one of them.
  await Notifications.setNotificationCategoryAsync('reply', [
    { identifier: 'reply', buttonTitle: texts.reply, textInput, options },
  ]);
  // Android puts the three beside each other, and cuts longer ones to the same words.
  const snooze = Platform.OS === 'android' ? texts.short : texts;
  await Notifications.setNotificationCategoryAsync(
    'snooze',
    SNOOZE.map((choice) => ({ identifier: `snooze_${choice}`, buttonTitle: snooze[choice], options })),
  );
  await Notifications.setNotificationCategoryAsync('approval', [
    { identifier: 'approval_allow', buttonTitle: texts.allow, options },
    { identifier: 'approval_deny', buttonTitle: texts.deny, options: { ...options, isDestructive: true } },
  ]);
}

export type Answer = { kind: 'reply' | 'snooze'; body: Record<string, unknown> };

export function answerOf(action: string, text = ''): Answer | null {
  if (action === 'reply') return { kind: 'reply', body: { text } };
  const [kind, choice] = action.split('_');
  return kind === 'snooze' ? { kind, body: { choice } } : null;
}

// A task gets the notification's data as text only; the library reads it for listeners alone.
export function withData(response: Notifications.NotificationResponse): Notifications.NotificationResponse {
  const { notification } = response;
  const { request } = notification;
  const { dataString } = request.content as { dataString?: unknown };
  if (typeof dataString !== 'string') return response;
  const content = { ...request.content, data: JSON.parse(dataString) as Record<string, unknown> };
  return { ...response, notification: { ...notification, request: { ...request, content } } };
}

// Android tells the task of push.ts and the listener below of the same answer when the app is open behind another one.
const sent = new Set<string>();

// Android only: on iOS modules/notification-answers sends it, as no JavaScript runs while the app is closed.
export async function sendAnswer(
  { actionIdentifier, userText, notification }: Notifications.NotificationResponse,
  tellUnsent: (about: Notifications.Notification, answer: Answer) => Promise<unknown>,
): Promise<void> {
  const answer = answerOf(actionIdentifier, userText);
  if (!answer) return;
  const { identifier, content } = notification.request;
  const key = `${identifier} ${notification.date} ${actionIdentifier}`;
  if (sent.has(key)) return;
  sent.add(key);
  try {
    const phone = await readPhone();
    if (!phone) throw new Error('No server');
    await askServer(phone, 'POST', `/api/phone/news/${content.data?.message}/${answer.kind}`, answer.body);
  } catch {
    await tellUnsent(notification, answer);
  }
  await Notifications.dismissNotificationAsync(identifier);
}

// Answered while Yana is on the screen: Android starts no task then.
export function followAnswers(tellUnsent: Parameters<typeof sendAnswer>[1]): void {
  if (Platform.OS !== 'android') return;
  Notifications.addNotificationResponseReceivedListener((response) => {
    if (AppState.currentState === 'active') void sendAnswer(response, tellUnsent);
  });
}
