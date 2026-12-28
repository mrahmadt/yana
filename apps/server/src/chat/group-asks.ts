import { GROUP_REPLIES_MAX } from '@app/contracts';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { RunTool, ToolOutcome } from './tools';

// A group member's question that hands the next turn to another member: what the line shows and the asked member reads.
export const QUESTION_MAX = 1000;

// A reply to the person's message as the queue of who answers reads it: its writer, how it ended, and the members it
// asked (`ask_member`), in order.
export type GroupReply = { assistantId: string | null; status: string; asked: string[] };

// A reply's place among those to the person's message, saved when it starts. `others`: the other members by their
// labels; `waiting`: those that answer the message after it anyway; `room`: how many more it may ask; `last`: the
// message gets no reply after it; `askedBy`: the member whose question it answers; `named`: the message is its own to
// answer too, which it has not done yet.
export type SavedTurn = {
  others: { id: string; label: string }[];
  waiting: string[];
  room: number;
  last: boolean;
  askedBy: string | null;
  named: boolean;
};

// The members still to answer the person's message after `replies` (its replies so far, in order), in order: those it
// named or Yana chose (`speakers`), each taken off when it answers; the members that a reply asked go first, before
// those that still wait, and a member that waits and is asked answers once. A reply that failed or was stopped asks
// no one.
export function groupQueue(speakers: string[], replies: GroupReply[]): string[] {
  let pending = [...speakers];
  for (const reply of replies) {
    const at = pending.indexOf(reply.assistantId ?? '');
    if (at >= 0) pending.splice(at, 1);
    // Stop ends them all: no one that waited answers the message any more, also after a later Try again.
    if (reply.status === 'stopped') pending = [];
    if (reply.status === 'failed' || reply.status === 'stopped') continue;
    const asked = [...new Set(reply.asked)].filter((id) => id !== reply.assistantId);
    pending = [...asked, ...pending.filter((id) => !asked.includes(id))];
  }
  return pending;
}

// The members that a reply's calls asked, in order.
export const askedBy = (tools: { name: string; status: string; ask?: { assistantId: string } }[] | null) =>
  (tools ?? []).flatMap((call) =>
    call.name === 'ask_member' && call.status === 'done' && call.ask ? [call.ask.assistantId] : [],
  );

// In a group, the other replies to the same message of the person: together they have one card of each kind that suggests
// something (About you, a plugin, a skill). None in a private chat.
export const repliesBeside = (replyId: string) => sql`(select m.id from messages m join messages r on r.id = ${replyId}
  where m.chat_id = r.chat_id and r.assistant_id is not null and m.id <> r.id and m.role = 'assistant'
    and m.seq > coalesce((select max(u.seq) from messages u
      where u.chat_id = r.chat_id and u.role = 'user' and u.seq < r.seq), 0))`;
export const suggestedBeside = (kind: string) =>
  `Not suggested: another reply to this message already has a card for ${kind}, and a message has one at most. If yours is needed too, say that the person can ask you for it in a new message.`;

// How many more members the reply being written may ask: the replies that the person's message may still get, less
// those already waiting. `earlier`: its replies before this one; `writer`: this reply's member.
export function groupRoom(speakers: string[], earlier: GroupReply[], writer: string): number {
  const waiting = groupQueue(speakers, [...earlier, { assistantId: writer, status: 'complete', asked: [] }]);
  return GROUP_REPLIES_MAX - earlier.length - 1 - waiting.length;
}

// `ask_member`: hands the next turn to another member of the group, with a question. The asked member answers after
// this reply, in the chat; one that waits anyway moves up and takes no room.
export function askMemberTool(input: Pick<SavedTurn, 'others' | 'waiting' | 'room'>): RunTool {
  const labels = input.others.map((member) => member.label);
  const Input = z.object({
    assistant: z.enum(labels as [string, ...string[]]).describe('Which assistant of this chat to ask, by its name.'),
    question: z
      .string()
      .trim()
      .min(1)
      .max(QUESTION_MAX)
      .describe(
        'The question, in one or two short sentences. It reads this whole chat and your reply: do not repeat what they say.',
      ),
  });
  // Calls of one reply run one after another, and each one that ended (also one that a recovered reply replays) is
  // counted before the next runs.
  const asked = new Set<string>();
  const taken = () => [...asked].filter((id) => !input.waiting.includes(id)).length;
  return {
    description:
      'Hand the next turn to another assistant of this chat with a question, when the request needs its work. It answers after your reply, in this chat, for everyone to read.',
    input: Input,
    pending: 'Asking an assistant…',
    completed: (outcome) => {
      if (outcome.status === 'done' && outcome.ask) asked.add(outcome.ask.assistantId);
    },
    run: async (raw): Promise<ToolOutcome> => {
      const parsed = Input.safeParse(raw);
      const member = parsed.success ? input.others[labels.indexOf(parsed.data.assistant)] : undefined;
      if (!parsed.success || !member)
        return {
          output: { error: `Only these assistants can be asked: ${labels.join(', ')}.` },
          status: 'failed',
          summary: 'Not asked: no such assistant in this chat',
        };
      const { question } = parsed.data;
      if (!asked.has(member.id) && !input.waiting.includes(member.id) && taken() >= input.room)
        return {
          output: { error: 'No one else can be asked about this message: it has had as many replies as it may.' },
          status: 'failed',
          summary: `Not asked: ${member.label}`,
        };
      return {
        output: {
          asked: member.label,
          note: `${member.label} answers after your reply, in this chat. Do not answer the question for it: end your reply.`,
        },
        status: 'done',
        summary: `Asked ${member.label}`,
        ask: { assistantId: member.id, name: member.label, question },
      };
    },
  };
}
