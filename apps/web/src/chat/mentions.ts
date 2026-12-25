import { type AssistantView, mentionSpans } from '@app/contracts';
import { createContext, useRef } from 'react';
import { smallKiteUrl } from '../components/kite';

// Someone that "@" names: an assistant, or everyone in a group. `pictures`: its photo or kite, or some of the group's.
// `page`: the address of the assistant's page; everyone has none.
export type Mentionable = { id: string; label: string; about: string; pictures: string[]; page?: string };

// Whom the chat's messages may name; given once around them.
export const Mentionables = createContext<Mentionable[]>([]);

// The same list for as long as it names the same: the server's list is read again with every reply, and a new one here
// would parse every message on the page again.
export function useSameTeam(team: Mentionable[]): Mentionable[] {
  const kept = useRef(team);
  const same =
    kept.current.length === team.length &&
    kept.current.every((old, index) => {
      const now = team[index];
      return (
        old.id === now?.id &&
        old.label === now.label &&
        old.about === now.about &&
        old.page === now.page &&
        old.pictures.join() === now.pictures.join()
      );
    });
  if (!same) kept.current = team;
  return kept.current;
}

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

// Whether the server asks the assistant named there, in a message to the main assistant (its `mentionOf`).
const startsMessage = (text: string, from: number, to: number) =>
  text.slice(0, from).trim() === '' && /^(?:$|[\s,:;.!?،؛؟])/u.test(text.slice(to));

// A text cut at the names it holds. `start`: only a name that starts the text counts, as in a message to the main
// assistant.
export function mentionPieces(text: string, team: Mentionable[], start = false): Piece[] {
  const pieces: Piece[] = [];
  let done = 0;
  for (const { index, from, to } of mentionSpans(
    text,
    team.map((member) => member.label),
  )) {
    if (from < done || (start && !startsMessage(text, from, to))) continue;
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
