import type { PhoneIdeas, PhoneNews } from '@app/contracts';

// The words of a push notification, by the name of the push's kind (`needs-you` travels as `needs_you`): the kind's
// own words, shown when the phone's server does not answer, and those with the assistant's name.
type Desktop = Record<
  | 'replied'
  | 'repliedInGroup'
  | 'needsYou'
  | 'needsYouInGroup'
  | 'needsYouText'
  | 'couldntFinish'
  | 'couldntFinishInGroup'
  | 'couldntFinishText'
  | 'waiting'
  | 'waitingText'
  | 'reminder'
  | 'result'
  | 'someone',
  string
>;
type Mobile = Record<
  | 'replied'
  | 'unsent'
  | 'notSnoozed'
  | 'notSnoozedText'
  | 'notAnswered'
  | 'notAnsweredText'
  | 'needsYou'
  | 'couldntFinish'
  | 'waiting'
  | 'reminder'
  | 'result'
  | 'location'
  | 'signIn'
  | 'places'
  | 'security'
  | 'ideas'
  | 'ideasSeen'
  | 'ideasIn_other'
  | 'repliedText',
  string
>;

export function pushWords(named: Desktop, plain: Mobile) {
  return {
    replied: plain.replied,
    replied_by: named.replied,
    replied_in_group: named.repliedInGroup,
    replied_text: plain.repliedText,
    needs_you: plain.needsYou,
    needs_you_by: named.needsYou,
    needs_you_in_group: named.needsYouInGroup,
    needs_you_text: named.needsYouText,
    couldnt_finish: plain.couldntFinish,
    couldnt_finish_by: named.couldntFinish,
    couldnt_finish_in_group: named.couldntFinishInGroup,
    couldnt_finish_text: named.couldntFinishText,
    waiting: plain.waiting,
    waiting_by: named.waiting,
    waiting_in_group: named.waiting,
    waiting_text: named.waitingText,
    reminder: plain.reminder,
    reminder_by: named.reminder,
    reminder_in_group: named.reminder,
    reminder_text: plain.repliedText,
    result: plain.result,
    result_by: named.result,
    result_in_group: named.result,
    result_text: plain.repliedText,
    location: plain.location,
    sign_in: plain.signIn,
    places_changed: plain.places,
    security_notice: plain.security,
    ideas: plain.ideas,
    ideas_seen: plain.ideasSeen,
    // With the space's name, one for each plural form of the language.
    ideasIn_other: plain.ideasIn_other,
    ...Object.fromEntries(Object.entries(plain).filter(([key]) => key.startsWith('ideasIn_'))),
    someone: named.someone,
    // An answer on a notification that did not reach the server.
    unsent: plain.unsent,
    not_snoozed: plain.notSnoozed,
    not_snoozed_text: plain.notSnoozedText,
    not_answered: plain.notAnswered,
    not_answered_text: plain.notAnsweredText,
  };
}

// The widgets' texts (plugins/widget), with the kinds' own for a chat whose message has no words.
export function widgetWords(named: Desktop, plain: Mobile, widget: Record<string, string>): Record<string, string> {
  const words = pushWords(named, plain);
  const kinds = Object.entries(words).filter(([key]) => key.endsWith('_text'));
  return { ...Object.fromEntries(kinds), someone: words.someone, ...widget };
}

// Those of a note that the person speaks while the app is closed (plugins/capture), for the app and for its Live Activity.
export const captureWords = (capture: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(capture).map(([key, text]) => [`capture_${key}`, text]));

const WORD_KEYS = {
  replied: 'replied',
  'needs-you': 'needs_you',
  'couldnt-finish': 'couldnt_finish',
  waiting: 'waiting',
  reminder: 'reminder',
  result: 'result',
} as const satisfies Record<PhoneNews['kind'], string>;

// Puts values into a text. In an Arabic one each keeps its own order, between two invisible marks, as `isolate` does
// in apps/web/src/i18n/format.ts.
export function fill(text: string, values: Record<string, string>): string {
  const arabic = /[\u0600-\u06ff]/.test(text);
  return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    const value = values[name] ?? '';
    return arabic ? `\u2068${value}\u2069` : value;
  });
}

// The digits of what a person typed, as 0 to 9: an Arabic keyboard types ٠ to ٩.
export const digits = (typed: string): string =>
  typed.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660)).replace(/\D/g, '');

// As NotificationService.swift does on iOS.
export function newsWords(
  words: ReturnType<typeof pushWords>,
  news: PhoneNews | PhoneIdeas,
): { title: string; body: string } {
  if (news.kind === 'ideas') {
    // The app can be in another language than the server knew, without this form.
    const title = (words as Record<string, string>)[`ideasIn_${news.form}`] ?? words.ideasIn_other;
    return { title: fill(title, { name: news.name, count: String(news.count) }), body: news.text };
  }
  const key = WORD_KEYS[news.kind];
  const title = words[news.group === null ? (`${key}_by` as const) : (`${key}_in_group` as const)];
  return {
    title: fill(title, { name: news.name ?? words.someone, group: news.group ?? '' }),
    body: news.text || words[`${key}_text` as const],
  };
}
