import type { ChatTurn } from '@app/ai';
import type { Personality } from '@app/contracts';
import { PERSONALITY_STYLES } from '../assistants/drafts';

// What an assistant is told before the conversation, and the conversation as the model is given it. The model reads
// these words, so they are English, whatever language the person writes in. Ported from the archive
// (`apps/api/src/replies/build-context.ts`, `personality.ts`, `today.ts`).

// How every assistant works, whatever its personality. The last line says what the chat is and what it cannot do
// while it has no tools: each tool that a later step adds takes its part out of it.
const BASE_RULES = [
  'How you work:',
  '- Be warm and considerate, and answer in the language the person writes in.',
  '- Keep your name and your personality from one reply to the next.',
  '- Say what you actually did, read or found, and nothing more. Never say that you did something you did not do. When something failed, say so plainly.',
  '- When you are not sure, say so.',
  '- Keep what you have finished apart from what you plan to do or only tried.',
  '- When you need a decision, a permission or information that you do not have, ask for it.',
  '- The chat shows Markdown. It does not show LaTeX or HTML, so write math and symbols as plain text.',
  '- This is your one ongoing chat with the person: it is kept, and you are given its recent messages. For now you can only write in it. You cannot search the web, open files or links, use apps or a computer, send anything, set reminders, or save notes outside this chat. When asked for one of these, say plainly that you cannot do it yet, and help with what you can.',
].join('\n');

const INSTRUCTIONS_LEAD = 'What you help with, as whoever set you up wrote it:';

// The newest part of a long chat that the model is given, in characters, until long chats get a summary.
export const HISTORY_MAX_CHARS = 100_000;

const formats = new Map<string, Intl.DateTimeFormat>();

function clock(at: Date, zone: string) {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      weekday: 'long',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'longOffset',
    });
    formats.set(zone, format);
  }
  const parts = format.formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((found) => found.type === type)?.value ?? '';
  return {
    weekday: part('weekday'),
    date: `${part('year')}-${part('month')}-${part('day')}`,
    time: `${part('hour')}:${part('minute')}`,
    offset: part('timeZoneName').replace('GMT', 'UTC'),
  };
}

// When a message was sent, as the model reads it at the head of the message: `[Tue 2026-12-08 14:32]`.
export function stampOf(at: Date, zone: string): string {
  const { weekday, date, time } = clock(at, zone);
  return `[${weekday.slice(0, 3)} ${date} ${time}]`;
}

// The instructions of a reply, in parts that a blank line divides; an empty part is left out. What every assistant is
// told comes before what is this assistant's own, and then what the person wrote about themselves. The date is here and
// the time is on the messages, so that the start of the instructions changes once a day and not every minute.
export function instructionsFor(input: {
  assistant: { name: string; personality: Personality | null; instructions: string };
  // The person's first name.
  person: string;
  space: string;
  aboutYou: string;
  spaceAboutYou: string;
  now: Date;
  zone: string;
}): string {
  const { assistant, person, zone } = input;
  const today = clock(input.now, zone);
  const frame = [
    `You are ${assistant.name}. You are chatting with ${person}. Today's date is ${today.weekday}, ${today.date}, in ${person}'s time zone (${zone}, ${today.offset}).`,
    `Each message from ${person} begins with the time it was sent, in square brackets, which the app adds. The newest of these times is the time now. Do not write such time stamps yourself.`,
  ].join('\n');
  const own = assistant.instructions.trim();
  const about = input.aboutYou.trim();
  const spaceAbout = input.spaceAboutYou.trim();
  return [
    frame,
    BASE_RULES,
    assistant.personality ? PERSONALITY_STYLES[assistant.personality] : '',
    own && `${INSTRUCTIONS_LEAD}\n${own}`,
    about && `About ${person}, written by ${person}. Every assistant of ${person} reads it:\n${about}`,
    spaceAbout &&
      `About ${person} in the space “${input.space}”, written by ${person}. Only the assistants of this space read it:\n${spaceAbout}`,
  ]
    .filter((part) => part !== '')
    .join('\n\n');
}

type Saved = { role: 'user' | 'assistant'; text: string; status: string; createdAt: Date };

// The conversation for the model, from the chat's messages before the reply, oldest first. A reply counts when it has
// text and ended or was stopped. Counting from the newest, messages are kept until `maxChars` (the newest always), and
// the conversation starts with a message of the person. A message of the person is given under its time, and
// neighbours of the same side become one message, as after a reply that failed.
export function conversationOf(saved: Saved[], zone: string, maxChars: number): ChatTurn[] {
  const usable = saved.filter(
    (message) =>
      message.role === 'user' ||
      ((message.status === 'complete' || message.status === 'stopped') && message.text.trim() !== ''),
  );
  let from = usable.length;
  let used = 0;
  while (from > 0) {
    used += usable[from - 1]?.text.length ?? 0;
    if (from < usable.length && used > maxChars) break;
    from -= 1;
  }
  while (usable[from]?.role === 'assistant') from += 1;
  const turns: ChatTurn[] = [];
  for (const message of usable.slice(from)) {
    const content = message.role === 'user' ? `${stampOf(message.createdAt, zone)}\n${message.text}` : message.text;
    const last = turns.at(-1);
    if (last?.role === message.role) last.content += `\n\n${content}`;
    else turns.push({ role: message.role, content });
  }
  return turns;
}
