import { type AssistantView, mentionSpans } from '@app/contracts';
import { createContext } from 'react';
import { smallKiteUrl } from '../components/kite';

// Someone that "@" names: an assistant, or everyone in a group. `pictures`: its photo or kite, or some of the group's.
// `page`: the address of the assistant's page; everyone has none.
export type Mentionable = { id: string; label: string; about: string; pictures: string[]; page?: string };

// Whom the chat's messages may name; given once around them.
export const Mentionables = createContext<Mentionable[]>([]);

export function mentionable(assistant: AssistantView, label: string): Mentionable {
  return {
    id: assistant.id,
    label,
    about: assistant.about.trim().split('\n')[0] ?? '',
    pictures: [assistant.photo ?? smallKiteUrl(assistant.kite)],
    page: `/s/${assistant.spaceId}/a/${assistant.id}`,
  };
}

// A piece of a text: words, or the name of a member with its "@", as it was written.
export type Piece = { text: string; member?: Mentionable };

// A text cut at the names it holds. `start`: only a name that starts the text counts, as in a message to the main
// assistant.
export function mentionPieces(text: string, team: Mentionable[], start = false): Piece[] {
  const pieces: Piece[] = [];
  let done = 0;
  for (const { index, from, to } of mentionSpans(
    text,
    team.map((member) => member.label),
  )) {
    if (from < done || (start && text.slice(0, from).trim() !== '')) continue;
    if (from > done) pieces.push({ text: text.slice(done, from) });
    pieces.push({ text: text.slice(from, to), member: team[index] });
    done = to;
  }
  if (done < text.length) pieces.push({ text: text.slice(done) });
  return pieces;
}

// A name's first word, which stays on one line with the picture, and the rest.
export function firstWord(name: string): [string, string] {
  const end = name.search(/\s/u);
  return end === -1 ? [name, ''] : [name.slice(0, end), name.slice(end)];
}
