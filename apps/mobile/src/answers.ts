import * as Notifications from 'expo-notifications';
import { AppState, Platform } from 'react-native';
import type en from '../../web/src/locales/en.json';
import { askServer, readPhone } from './phone';

// Answering on a notification: Reply to an assistant, and Snooze on a reminder.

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
  await Notifications.setNotificationCategoryAsync(
    'snooze',
    SNOOZE.map((choice) => ({ identifier: `snooze_${choice}`, buttonTitle: texts[choice], options })),
  );
}

// Android tells the task of push.ts and the listener below of the same answer when the app is open behind another one.
const sent = new Set<string>();

// Android only: on iOS modules/notification-answers sends it, as no JavaScript runs while the app is closed.
export async function sendAnswer(
  { actionIdentifier, userText, notification }: Notifications.NotificationResponse,
  tellUnsent: (about: Notifications.Notification, reply: string | null) => Promise<unknown>,
): Promise<void> {
  const reply = actionIdentifier === 'reply' ? (userText ?? '') : null;
  if (reply === null && !actionIdentifier.startsWith('snooze_')) return;
  const { identifier, content } = notification.request;
  const key = `${identifier} ${notification.date} ${actionIdentifier}`;
  if (sent.has(key)) return;
  sent.add(key);
  try {
    const phone = await readPhone();
    if (!phone) throw new Error('No server');
    const path = `/api/phone/news/${content.data?.message}`;
    if (reply === null)
      await askServer(phone, 'POST', `${path}/snooze`, { choice: actionIdentifier.slice('snooze_'.length) });
    else await askServer(phone, 'POST', `${path}/reply`, { text: reply });
  } catch {
    await tellUnsent(notification, reply);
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
