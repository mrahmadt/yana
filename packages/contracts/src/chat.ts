import { problem, type TextValues } from '@app/text';
import { z } from 'zod';
import type { MessageFile } from './files';
import type { EffortLevel, MemorySettings } from './index';
import type { PluginSuggestionCard, SkillRemovalCard, SkillSuggestionCard } from './plugins';
import type { ServerQuestion } from './questions';
import type { RoutineFailure, RoutineProposal, RoutineSchedule } from './routines';
import type { UsageTotals } from './usage';
import type { DocumentType, VaultKeyAsk, VaultLoginAsk, VaultUse } from './vault';

// The assistant chat: its messages, what a page is told while it is open, and how a page puts the two together.

export const MESSAGE_MAX = 50_000;
// Includes an unfinished or unknown command. None of these are messages, even with attachments.
export const isCommandDraft = (text: string) => text.trimStart().startsWith('/');
export const SendMessageSchema = z
  .object({
    text: z
      .string()
      .trim()
      .max(MESSAGE_MAX, problem('validation.messageTooLong'))
      .refine((text) => !isCommandDraft(text), problem('validation.commandInBox')),
    // A file of the assistant's Files that goes with the message: one at most, for now.
    files: z
      .array(z.uuid())
      .max(10, problem('validation.tooManyFiles'))
      .refine((ids) => new Set(ids).size === ids.length, problem('validation.fileTwice'))
      .optional(),
    // In a group's chat, a message sent with Reply: the reply of an assistant that it answers.
    replyTo: z.uuid().optional(),
    // The ideas whose message the person sends with this one, from the Ideas page: they are done once it is saved.
    ideas: z.array(z.uuid()).max(10).optional(),
  })
  .refine((body) => body.text !== '' || (body.files?.length ?? 0) > 0, {
    message: problem('validation.writeMessage'),
    path: ['text'],
  });

export type ChatAbout = {
  replyModel: string | null;
  backgroundModel: string | null;
  contextWindow: number | null;
  // Estimated text of the latest summary and the conversation since it, excluding tools, instructions and files.
  chatTokens: number;
  effort: EffortLevel;
  memory: MemorySettings['mode'];
};

// Null where no provider reported the count. Cache reads and writes can already be included in input.
export type ChatTokens = {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
};
export type ChatUsage = { timeZone: string; today: ChatTokens; overall: ChatTokens };

// What a reply of the main assistant took with the asks it made: `asked`, how many other assistants made a model call
// for it; the totals as on the Usage pages.
export type ReplyCost = UsageTotals & { asked: number };

export type CompactResult = { status: 'compacted' | 'nothing' | 'changed' | 'failed' };

// The exact selection the person saw. The server recomputes it under the chat lock before deleting anything.
export type ResetPreview = { remove: number; keep: number; throughSeq: number; attempts: number };
export const ResetMessagesSchema = z.object({
  confirm: z.literal(true),
  remove: z.number().int().positive(),
  keep: z.number().int().nonnegative(),
  throughSeq: z.number().int().positive(),
  attempts: z.number().int().positive(),
});
export type ChatReset = { type: 'reset'; chatId: string; assistantId: string; deletedThrough: number; keep: number };

export const FindMessagesSchema = z.object({
  text: z.string().trim().min(1).max(MESSAGE_MAX),
  before: z.number().int().positive().optional(),
});
export type FindMessages = z.output<typeof FindMessagesSchema>;
export type ChatMatches = {
  matches: Pick<ChatMessage, 'seq' | 'role' | 'text' | 'createdAt'>[];
  hasEarlier: boolean;
};

// Stop and Try again name the try of the reply that the person saw, so that a late request cannot act on a later one.
export const ReplyAttemptSchema = z.object({ attempt: z.number().int().min(1) });
// Answer now: the line of the ask that the reply stops waiting for.
export const AnswerNowSchema = ReplyAttemptSchema.extend({ callId: z.string().min(1).max(200) });
// One piece of a reply read aloud: a long reply is read in pieces, from 0.
export const ReplySpeechSchema = z.object({ piece: z.number().int().min(0).max(1000) });
// The piece's sound as base64, and how many pieces the reply has.
export type ReplySpeech = { mimeType: string; data: string; pieces: number };

// A tool call of a reply, as the page shows it: never what the tool was given or gave back, which can hold what the
// person asked not to keep, only a line written for them. `offset`: the length of the reply's text when it was made.
// `always`: allowed, and the person chose to allow every use of the tool from now on.
export type ApprovalDecision = 'allowed' | 'always' | 'denied' | 'stopped' | 'replaced' | 'expired';

export type ToolCall = {
  id: string;
  name: string;
  offset: number;
  // `waiting`: the call waits for the person's approval, on the card that `approval` describes.
  status: 'running' | 'waiting' | 'done' | 'failed';
  summary: string;
  // The key of `summary` in packages/text and its values, for a common line.
  summaryKey?: string;
  summaryValues?: TextValues;
  // A call that asks for approval: the request (`POST /api/approvals/:id`) and what the card says, written by Yana's
  // code: "{{name}} wants to {{action}}", with `detail` under it. It stays once answered, for the card's history, with
  // how it was decided: the person allowed or denied it, the reply was stopped (Stop, or the assistant's deletion), the
  // person wrote a new message instead, or no one answered in time. `keyAsk`: the card asks the person for an API key
  // instead (`POST /api/spaces/:spaceId/vault/asks/:id`), which goes to the vault and never into the chat.
  // `needsYou`: the assistant asks the person to do a step on its computer (`detail`: why); allowed is I'm done, denied
  // is Skip. `codeAsk`: the card asks for a one-time code for a site (`detail`: why), which is typed there and kept
  // nowhere (`POST /api/approvals/:id/code`). `cardAsk`: the card asks before a payment card is filled in on a site;
  // `docAsk`: the same for an identity document; `payAsk`: before a press that pays;
  // `certAsk`: before a device on the person's network is opened whose certificate the browser does not trust, `changed`
  // when another one was allowed for it before;
  // `reason`: the assistant's words; `cvc`: it also takes the security code, which is not saved, on the same address.
  approval?: {
    id: string;
    action: string;
    detail?: string;
    decision?: ApprovalDecision;
    keyAsk?: VaultKeyAsk;
    // The card asks for a login, which goes to the vault the same way.
    loginAsk?: VaultLoginAsk;
    codeAsk?: { host: string };
    cardAsk?: { host: string; reason: string; cvc: boolean };
    docAsk?: { host: string; reason: string };
    payAsk?: PayAsk;
    certAsk?: { host: string; changed?: true };
    needsYou?: true;
    // A plugin tool's card: `always`, it may also be allowed for every use; `again`, the tool is allowed, and asks
    // again because the reply has read outside material.
    always?: true;
    again?: true;
    // The same on a card for an item of the vault: what Always allow would cover.
    vaultUse?: VaultUse;
    // A reminder or a place to save, which the card shows in full: the button says Save.
    saves?: true;
    // Auto's safety check did not let it run, so the person decides.
    unsure?: true;
    // A routine's card: when the run stops waiting. A message in the chat is no answer to it.
    until?: string;
    // A server asks the person during a call: a form or a page to open (`POST /api/approvals/:id/question`).
    question?: ServerQuestion;
  };
  // Pages the call found or read, for the page to link: http and https only. A page read's link holds the page's
  // first pictures, as Yana's page reader found them: the only pictures that the page loads.
  links?: { title: string; url: string; pictures?: { url: string; alt: string }[] }[];
  // A search's whole query, when `summary` holds only its start.
  // Kept for short queries too, so the page can tell which way the query reads.
  query?: string;
  // The provider's queries in order, when it gave several or the call has not finished.
  queries?: string[];
  // A file of the person that the call read or handed back, for the page to open; its id is null once it was deleted.
  file?: MessageFile;
  // A plain reminder action in this assistant's chat. Never the previous values, nor the message (`item` below is a title).
  // `at` and `timeZone`: when a one-time reminder that the call set is due, for the page to say it as "tomorrow".
  reminder?: {
    assistantId: string;
    id: string;
    receiptId?: string;
    undone?: boolean;
    at?: string;
    timeZone?: string;
    // The title of the open work that the reminder is for, and whether the call changed the item's own reminder.
    item?: string;
    changed?: boolean;
  };
  proposal?: RoutineProposal;
  // A suggestion for About you (`about_you_suggest`): its card. The call holds the suggestion's id and texts; the
  // decision is the suggestion's own (`POST /api/about-you-suggestions/:id`), given when the chat is read and in the
  // answer's message. With no decision, the card waits. `replaces`: the piece of About you that `content` changes.
  aboutYou?: AboutYouCard;
  // A plugin the assistant suggests (`plugin_suggest`): its card. How it stands is the suggestion's own record
  // (`GET /api/assistants/:id/plugin-suggestions`).
  pluginSuggestion?: PluginSuggestionCard;
  // A skill the assistant wrote (`skill_suggest`): its card. How it stands: `GET /api/assistants/:id/skill-suggestions`.
  skillSuggestion?: SkillSuggestionCard;
  skillRemoval?: SkillRemovalCard;
  // A call of the main assistant that asked another assistant of its space: who, and its answer once it came.
  // `direct`: the person asked it, with "@Name" at the start of their message; `left`: the person chose not to wait
  // for it (Answer now); `background`: it runs in the background (its id, for Stop, and how far it is), and its answer
  // comes in a notice of its own.
  ask?: {
    assistantId: string;
    name: string;
    answer?: string;
    // In a group (`ask_member`): the question that hands the next turn to the member asked.
    question?: string;
    direct?: true;
    left?: true;
    background?: { id: string; state: BackgroundState };
  };
  // A command on the assistant's computer (`computer_run`): the whole command, how it ended and the end of its output,
  // with the space's vault values taken out.
  computer?: ComputerRun;
  // A file the assistant wrote (the start of its content) or edited (the replaced text and the new), on its computer,
  // with the space's vault values taken out.
  computerFile?: { path: string; preview?: string; old?: string; new?: string };
  // The work needs the assistant's computer, which the person turned off in its settings: the page offers, under the
  // reply, to turn it on.
  computerOffer?: true;
  // The work needs a place that the person has not saved, by the name to give it: the page offers, under the reply, to
  // add it.
  placeOffer?: string;
  // The assistant's computer was rebuilt or updated (a new system) just before this call; shown once, above it.
  computerNote?: 'rebuilt' | 'updated' | 'restored';
  // A screen tool's picture of the screen after the call, by its id (GET /api/screen-pictures/:id).
  screenPicture?: string;
  // The person's plugin whose tool this is, for its logo. Calls from before 28 December 2026 have none. `reads`: the
  // tool only reads, by its server's word; `did`: the start of what one that may change something was given.
  // `skipped`: the tool never ran. `uncertain`: an opaque match for a change the server may have made.
  plugin?: { id: string; name: string; reads?: true; did?: string; skipped?: true; uncertain?: string };
  // The view of a server's tool, by its id (GET /api/plugins/views/:id): the server's own page with what the call gave.
  pluginView?: string;
  // A video that is being made (`generate_video`): its id, for Stop, and how far it is. It comes in a message of its own.
  video?: { id: string; state: BackgroundState };
};

export type BackgroundState = 'running' | 'done' | 'failed' | 'stopped';

export type ComputerRun = {
  command: string;
  // Null when it did not get to run (the computer could not start, say), or when how it ended is not known.
  exitCode: number | null;
  output: string;
  // What ended it, when not itself: its time limit, Stop, more than 50 MB of output, or nothing is known (it was sent,
  // but its result did not come back; `lost`: a background job whose computer restarted).
  ended?: 'timedout' | 'stopped' | 'toolarge' | 'unknown' | 'lost';
  // It goes on in the background: its id, for Stop, and how far it is. `output` is what it had printed by then; its end
  // comes in a notice of its own.
  job?: { id: string; state: BackgroundState; startedAt: string };
};

// The names of the space's other assistants as the main assistant and "@Name" choose them, in the space's order: a
// name that two assistants share gets its place, as "Travel (2)".
export function teamLabels(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return count === 1 ? name : `${name} (${count})`;
  });
}

// A press that pays, as the page shows it: the site, the button's words and the total (null when the page shows none
// that Yana can read), with the assistant's own words on what it buys.
export type PayAsk = { host: string; button: string; total: string | null; reason: string };

// `kept`: the assistant has the line in its own memory too, until the person adds it.
export type AboutYouCard = {
  id: string;
  content: string;
  replaces?: string;
  kept?: true;
  decision?: AboutYouDecision;
};
export const ABOUT_YOU_DECISIONS = ['added', 'dismissed'] as const;
export type AboutYouDecision = (typeof ABOUT_YOU_DECISIONS)[number];
// The answer to a card: Add (or Change, for a change) or Dismiss. The server answers `{ message }`, the reply with the
// card as it is now, and publishes it to the person's other pages.
export const AboutYouAnswerSchema = z.strictObject({ decision: z.enum(['add', 'dismiss']) });
export type AboutYouAnswer = z.infer<typeof AboutYouAnswerSchema>;

export const SNOOZE_CHOICES = ['10m', '1h', '3h', 'tomorrow'] as const;
export const SnoozeSchema = z.strictObject({ choice: z.enum(SNOOZE_CHOICES) });
export type SnoozeChoice = (typeof SNOOZE_CHOICES)[number];

export type RoutineMessage =
  | {
      // A routine's run asks the person before it acts: the message holds that one call, with its card. Like a failure,
      // the model is not given it.
      kind: 'asks';
      routineId: string;
      runId: string;
      name: string | null;
      timeZone: string;
    }
  | {
      kind: 'reminder';
      dueAt: string;
      timeZone: string;
      // Sent again by Snooze.
      snoozed?: boolean;
      // Snoozed until this instant, shown in `snoozeZone` (the space's zone when it was snoozed).
      snoozedUntil?: string | null;
      snoozeZone?: string;
      // Raised by every snooze change, so that an open page takes the newer copy of the message.
      revision?: number;
      // The item of open work that the reminder is for: a snooze is not sent once the item is done or deleted.
      openWorkId?: string;
    }
  | {
      kind: 'failure';
      assistantId: string;
      routineId: string;
      name: string | null;
      timeZone: string;
      reason: RoutineFailure;
      paused: boolean;
    }
  | {
      // A vault item that expires within 7 days, told once for each expiry date in the space's main assistant's chat.
      // Like a failure, it is the person's notice only: the model is not given it.
      kind: 'vault';
      spaceId: string;
      itemId: string;
      title: string;
      // The day it expires, YYYY-MM-DD.
      expires: string;
      // An identity document's kind: its reminder comes earlier (six months for a passport, one for the others).
      document?: DocumentType;
    }
  | {
      // An account of a plugin stopped working: its sign-in ended, or its key is refused. `name`: the plugin, with the
      // account's label if it has one. As a failure, the model is not given it.
      kind: 'account';
      pluginId: string;
      accountId: string;
      name: string;
      needs: 'signIn' | 'key';
    }
  | {
      // The space's main assistant asked this assistant to do a piece of work: `task` is what it asked, the message's
      // text is the answer. `askId` names the ask once (the main assistant's reply and its call). `direct`: the person
      // asked it in the main assistant's chat, with "@Name".
      kind: 'ask';
      askId: string;
      fromId: string;
      fromName: string;
      task: string;
      direct?: true;
    }
  | {
      // The person pressed Enable on a plugin's card of a reply, which may be an older one. The message's text is empty,
      // and the pages do not show it: the card says it. The assistant's follow-up answers this notice. `reason`: what
      // the card said that the plugin is for.
      kind: 'enabled';
      cardId: string;
      name: string;
      reason: string;
    }
  | {
      // In the main assistant's chat: an ask that ran in the background has ended. The message's text is the answer,
      // empty when there is none (`failed` says why). The main assistant's follow-up answers this notice.
      kind: 'answered';
      askId: string;
      assistantId: string;
      name: string;
      task: string;
      failed?: string;
    }
  | {
      // A background job on the assistant's computer has ended by itself: the command and the end of its output, with
      // the space's vault values taken out. The message's text is empty. The assistant's follow-up answers this notice.
      kind: 'job';
      jobId: string;
      command: string;
      // Null when it was lost.
      exitCode: number | null;
      output: string;
      ended?: 'timedout' | 'toolarge' | 'lost';
      startedAt: string;
      // No follow-up: the assistant replied to job after job with nothing new from the person, who writes next.
      waits?: true;
    }
  | {
      // A video that the assistant started has ended. When it is done, the message's one call holds its file, and its
      // text says what it shows; else `failed` says why, and the text is empty.
      kind: 'video';
      videoId: string;
      name: string;
      failed?: string;
    }
  | {
      // The assistant looked back at its chat, as it does every two weeks, and proposes a skill or a plugin: the
      // message's text says what it noticed, and its calls hold the cards.
      kind: 'review';
    }
  | {
      kind: 'work';
      name: string | null;
      timeZone: string;
      routineId?: string;
      dueAt?: string;
      startedAt?: string;
      // Written from the assistant's open work: a run without that access is not given this report.
      openWork?: boolean;
    };

export type ChatMessage = {
  id: string;
  // The order of a chat's messages.
  seq: number;
  role: 'user' | 'assistant';
  text: string;
  // Delivered by the assistant independently of any reply or user message.
  routine?: RoutineMessage;
  status: 'complete' | 'streaming' | 'stopped' | 'failed';
  // Which try of a reply this is: 1, and one more for each Try again.
  attempt: number;
  // Why a reply failed, as a sentence for the person.
  error: string | null;
  // The key of `error` in packages/text and its values, for a common reason.
  errorKey?: string;
  errorValues?: TextValues;
  // The reply's tool calls, in the order they were made.
  tools: ToolCall[];
  // The pages the AI's own search cited, for the page to list under the answer.
  sources: { title: string; url: string }[];
  // The reply stopped at its effort limit, and Keep going can take it on.
  continuable: boolean;
  // A message sent while a reply was being written: it waits for the reply to end, or it joined the reply's task.
  delivery: 'waiting' | 'joined' | null;
  // A person's message: the file that went with it, as its card shows it. Left out of a message that the server sends
  // again only to change its other fields: the page keeps the cards it has.
  files?: MessageFile[];
  // In a group's chat, the assistant that wrote a reply; missing once that assistant is deleted.
  assistantId?: string;
  // In a group's chat, a message of the person sent with Reply.
  quote?: MessageQuote;
  // In a group's chat, a message of the person that named no one: the members that Yana chose to answer it, in order.
  chosen?: string[];
  createdAt: string;
};
// The reply that a message answers, as it was when the message was sent: its writer (null once deleted) and how it
// began.
export type MessageQuote = { messageId: string; assistantId: string | null; text: string };
export const QUOTE_MAX = 200;

// A group: several assistants of one space in one chat with the person. `members`: their ids, in the order chosen.
// `newest`: its chat's newest reply; `routineSeq`: the newest message there that came by itself, as a video; `read`: the
// newest of both that the person has seen there.
export type GroupView = {
  id: string;
  spaceId: string;
  name: string;
  purpose: string;
  chatId: string;
  members: string[];
  newest: ReplyMark | null;
  routineSeq?: number;
  read: ReadMark;
  last?: LastMessage;
};
export const GROUP_MEMBERS_MIN = 2;
export const GROUP_MEMBERS_MAX = 5;
// What a group is for, in the person's words: a few lines that every member reads.
export const GROUP_PURPOSE_MAX = 500;
const groupName = z.string().trim().min(1, problem('validation.enterName')).max(80);
const groupPurpose = z.string().trim().max(GROUP_PURPOSE_MAX);
const groupAssistants = z
  .array(z.uuid())
  .min(GROUP_MEMBERS_MIN, problem('validation.fewAssistants', { count: GROUP_MEMBERS_MIN }))
  .max(GROUP_MEMBERS_MAX, problem('validation.manyAssistants', { count: GROUP_MEMBERS_MAX }))
  .refine((ids) => new Set(ids).size === ids.length, problem('validation.assistantTwice'));
export const GroupCreateSchema = z.strictObject({
  name: groupName,
  purpose: groupPurpose.optional(),
  assistantIds: groupAssistants,
});
// A change of a group: any of its name, its purpose and its members (all of them, in their order).
export const GroupEditSchema = z
  .strictObject({
    name: groupName.optional(),
    purpose: groupPurpose.optional(),
    assistantIds: groupAssistants.optional(),
  })
  .refine((edit) => Object.values(edit).some((value) => value !== undefined), problem('validation.nothingToChange'));

// Where a text names members with "@", by their labels (`teamLabels`): the name's place in `labels`, and where it starts
// (at its "@") and ends in the text. A name counts in any case, the longest that fits, when "@" does not follow a word
// (as in an address) and no letter or digit follows the name.
export function mentionSpans(text: string, labels: string[]): { index: number; from: number; to: number }[] {
  const longestFirst = labels.map((label, index) => ({ label, index })).sort((a, b) => b.label.length - a.label.length);
  const spans: { index: number; from: number; to: number }[] = [];
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    if (/[\p{L}\p{N}_.+-]/u.test(text.charAt(at - 1))) continue;
    const hit = longestFirst.find(
      ({ label }) =>
        label !== '' &&
        text.slice(at + 1, at + 1 + label.length).toLowerCase() === label.toLowerCase() &&
        !/[\p{L}\p{N}]/u.test(text.charAt(at + 1 + label.length)),
    );
    if (hit) spans.push({ index: hit.index, from: at, to: at + 1 + hit.label.length });
  }
  return spans;
}

// The members that a message to a group names with "@": their places in `labels`, in the order named, each once.
export function mentionsIn(text: string, labels: string[]): number[] {
  return [...new Set(mentionSpans(text, labels).map((span) => span.index))];
}

// In a message to a group, "@everyone" asks every member: each answers once.
export const EVERYONE = 'everyone';
// The most replies that one message of the person gets in a group, its members' asks of each other included.
export const GROUP_REPLIES_MAX = 6;
// The members that a message to a group asks to answer, by their labels: their places in `labels`, in the order asked,
// each once. "@everyone" asks, at its place, every member not yet named. None: the message names no one.
export function askedIn(text: string, labels: string[]): number[] {
  const asked: number[] = [];
  for (const at of mentionsIn(text, [...labels, EVERYONE]))
    for (const index of at === labels.length ? labels.keys() : [at]) if (!asked.includes(index)) asked.push(index);
  return asked;
}

// Chat and the two menus need only the IDs. A saved reply outlives its chat: only messageId is lost with it.
export type SavedReplyMark = { id: string; messageId: string | null; assistantId: string };
export type SavedReply = SavedReplyMark & {
  assistantName: string;
  // The group whose chat it was written in, by its name then; null for a reply of a private chat.
  groupName: string | null;
  kite: string;
  title: string;
  text: string;
  sources: ChatMessage['sources'];
  savedAt: string;
};

// Where a chat's newest summary ends: the messages up to `throughSeq` reach the model through it.
export type SummaryMark = { throughSeq: number; createdAt: string };
export type ChatView = {
  chatId: string;
  // A load that left before a reset must never restore older messages or a summary that covered them.
  deletedThrough?: number;
  messages: ChatMessage[];
  // An older reply still in progress, outside the newest page. It does not move the history cursor.
  activeReply?: ChatMessage;
  // Whether the chat has messages older than these.
  hasEarlier: boolean;
  summary: SummaryMark | null;
  // Whether the model that writes the chat's replies sees pictures, and whether another model of the server does (so
  // that choosing one in Settings helps). The server decides again at Send.
  seesImages?: boolean;
  imagesElsewhere?: boolean;
};
// The later of two summary marks: a page keeps the newest it has heard of.
export function laterSummary(current: SummaryMark | null, next: SummaryMark | null): SummaryMark | null {
  if (!next) return current;
  return !current || next.throughSeq > current.throughSeq ? next : current;
}

// `offset`: the length of the reply's text before this piece, in UTF-16 units.
export type ChatDelta = {
  type: 'delta';
  chatId: string;
  messageId: string;
  attempt: number;
  offset: number;
  text: string;
};
export type ChatToolEvent = { type: 'tool'; chatId: string; messageId: string; attempt: number; call: ToolCall };
// Which try of which reply: the newest reply of a chat, with how it stands.
// `needsYou`: a call of the streaming reply waits for the person's approval.
export type ReplyMark = { id: string; seq: number; attempt: number; status: ChatMessage['status']; needsYou?: boolean };
// The newest try of a reply that the person has seen in its chat; 0 and 0 before any.
export type ReadMark = { seq: number; attempt: number; routineSeq?: number };
// A chat's newest message, for the side menu: the start of its text (Markdown) and when it was written. In a group,
// `assistantId` is the member that wrote it.
export type LastMessage = {
  seq: number;
  role: ChatMessage['role'];
  text: string;
  at: string;
  assistantId?: string;
};
// Mark as read and Save both name the try of a reply that the person saw.
export const ReplyReferenceSchema = ReplyAttemptSchema.extend({ messageId: z.uuid() });

export type ChatEvent =
  | ChatReset
  | { type: 'message'; chatId: string; assistantId: string; message: ChatMessage }
  // A message of a group's chat, which is no assistant's own; a reply names its writer itself.
  | { type: 'group-message'; chatId: string; groupId: string; message: ChatMessage }
  // The person's groups changed (one was made, renamed or deleted, or a reply of one was seen): the lists read again.
  | { type: 'groups' }
  | { type: 'read'; chatId: string; assistantId: string; read: ReadMark }
  | { type: 'summary'; chatId: string; assistantId: string; summary: SummaryMark; deletedThrough?: number }
  // An assistant's notices of Files changed: the page reads them again; with `files`, its files changed too (a
  // description was written), and an open Files page reads its list again.
  | { type: 'notices'; assistantId: string; files?: true }
  // A group's files changed (a description was written, a file was written or changed), or the notices about them:
  // an open Files page of the group reads its list again, and its chat its notices.
  | { type: 'group-files'; groupId: string }
  // An assistant's computer came into Problem or out of it: the sidebar's mark follows.
  | { type: 'computer'; assistantId: string; problem: boolean }
  // An assistant asks where the person is, or no longer does: the phone app reads the question again.
  | { type: 'location' }
  // The person's saved places changed: open pages read them again, and the phone app watches the new ones.
  | { type: 'places' }
  | ChatDelta
  | ChatToolEvent
  // On opt-in, the opening ping reports the state covered by this subscription.
  | { type: 'ping'; revision?: string };

// How far a call has come: running, waiting for approval, running once answered (it keeps its `approval`), ended.
const callStage = (call: ToolCall) =>
  call.status === 'done' || call.status === 'failed'
    ? 3
    : call.status === 'running' && call.approval
      ? 2
      : call.status === 'waiting'
        ? 1
        : 0;

// The calls of two copies of the same reply, together: each once, in the order they were made. A call that has ended
// stays ended, and one never goes back to an earlier stage.
function mergeTools(current: ToolCall[], next: ToolCall[]): ToolCall[] {
  const merged = [...current];
  for (const call of next) {
    const index = merged.findIndex((item) => item.id === call.id);
    const was = merged[index];
    if (!was) merged.push(call);
    else if (callStage(was) < 3 && callStage(call) >= callStage(was)) merged[index] = call;
  }
  return merged;
}

// Answers and events reach a page in any order, so a page never replaces what it has with what arrives: it keeps the
// one that says more. A later try wins; within a try an ended reply wins, and of two that are still being written the
// longer text, with the calls of both.
// A background ask, job or video only ends, never runs again: its line takes an ended state from either copy.
export function withBackgroundState(call: ToolCall, state: BackgroundState): ToolCall {
  if (call.ask?.background) return { ...call, ask: { ...call.ask, background: { ...call.ask.background, state } } };
  if (call.computer?.job) return { ...call, computer: { ...call.computer, job: { ...call.computer.job, state } } };
  if (call.video) return { ...call, video: { ...call.video, state } };
  return call;
}

const backgroundState = (call: ToolCall) => (call.ask?.background ?? call.computer?.job ?? call.video)?.state;

function withEndedAsks(kept: ChatMessage, other: ChatMessage): ChatMessage {
  const ended = new Map(
    other.tools.flatMap((call) =>
      [backgroundState(call) ?? 'running']
        .filter((state) => state !== 'running')
        .map((state): [string, BackgroundState] => [call.id, state]),
    ),
  );
  const runs = (call: ToolCall) => backgroundState(call) === 'running';
  if (!kept.tools.some((call) => runs(call) && ended.has(call.id))) return kept;
  return {
    ...kept,
    tools: kept.tools.map((call) => {
      const state = runs(call) ? ended.get(call.id) : undefined;
      return state ? withBackgroundState(call, state) : call;
    }),
  };
}

function newer(current: ChatMessage, next: ChatMessage): ChatMessage {
  // A message that waited only stops waiting (it joined, or a reply answered it, or Stop ended it).
  if (current.role === 'user') return current.delivery === 'waiting' && next.delivery !== 'waiting' ? next : current;
  if (next.attempt !== current.attempt) return next.attempt > current.attempt ? next : current;
  // A reminder changes only by Snooze, which raises its revision.
  if (current.routine?.kind === 'reminder' && next.routine?.kind === 'reminder')
    return (next.routine.revision ?? 0) > (current.routine.revision ?? 0) ? next : current;
  // A routine's card only moves on: it waits, is answered, and its call ends.
  if (current.routine?.kind === 'asks') return { ...current, tools: mergeTools(current.tools, next.tools) };
  // An ended reply only gains calls afterwards, as when memory learns from it: the copy with more is the later one.
  // Keep going is only ever taken away within a try: the copy without it is the later one.
  if (current.status !== 'streaming' && next.status !== 'streaming') {
    const later =
      next.tools.length !== current.tools.length
        ? next.tools.length > current.tools.length
        : current.continuable && !next.continuable;
    const kept = withEndedAsks(later ? next : current, later ? current : next);
    // A card that is answered on its message (a routine's, a skill's removal) stays answered, whichever copy is kept.
    const card = (call: ToolCall) => call.proposal ?? call.skillRemoval;
    const answered = (later ? current : next).tools.filter((call) => card(call)?.decision);
    if (!answered.length) return kept;
    return {
      ...kept,
      tools: kept.tools.map((call) => {
        const open = card(call);
        return (open && !open.decision && answered.find((each) => card(each)?.id === open.id)) || call;
      }),
    };
  }
  if (current.status !== 'streaming') return current;
  if (next.status !== 'streaming') return next;
  const longer = next.text.length > current.text.length ? next : current;
  return { ...longer, tools: mergeTools(current.tools, next.tools) };
}

// The messages with `incoming` added, each merged with the one the page already has, in the chat's order.
export function mergeMessages(messages: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(messages.map((message) => [message.id, message]));
  for (const message of incoming) {
    const current = byId.get(message.id);
    byId.set(message.id, current ? newer(current, message) : message);
  }
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

// The messages with a piece of a reply's text added. `gap`: the page missed something, and loads the chat again.
export function applyDelta(messages: ChatMessage[], delta: ChatDelta): { messages: ChatMessage[]; gap: boolean } {
  const index = messages.findIndex((message) => message.id === delta.messageId);
  const message = messages[index];
  if (!message || delta.attempt > message.attempt) return { messages, gap: true };
  if (delta.attempt < message.attempt || message.status !== 'streaming') return { messages, gap: false };
  if (delta.offset > message.text.length) return { messages, gap: true };
  // A piece that the page partly has already: only what lies beyond its text is new.
  const fresh = delta.text.slice(message.text.length - delta.offset);
  if (fresh === '') return { messages, gap: false };
  const next = [...messages];
  next[index] = { ...message, text: message.text + fresh };
  return { messages: next, gap: false };
}

// The messages with a tool call of a reply added or brought up to date. `gap`: the page missed something, as for a
// piece of text.
export function applyTool(messages: ChatMessage[], event: ChatToolEvent): { messages: ChatMessage[]; gap: boolean } {
  const index = messages.findIndex((message) => message.id === event.messageId);
  const message = messages[index];
  if (!message || event.attempt > message.attempt) return { messages, gap: true };
  if (event.attempt < message.attempt || message.status !== 'streaming') return { messages, gap: false };
  // The text before a call comes before the call: a call past the text means that pieces were missed.
  if (event.call.offset > message.text.length) return { messages, gap: true };
  const tools = mergeTools(message.tools, [event.call]);
  const next = [...messages];
  next[index] = { ...message, tools };
  return { messages: next, gap: false };
}

// What an assistant is doing, from its newest reply. "Needs you" comes with approvals.
export type AssistantActivity = 'ready' | 'working' | 'couldnt-finish' | 'paused';

// The same with Needs you, which wins over Working: a call of the streaming reply waits for the person's approval.
export type AssistantState = AssistantActivity | 'needs-you';

// `routineAsks`: a routine of the assistant waits for the person's answer.
export function stateOf(newest: ReplyMark | null, routineAsks = false): AssistantState {
  return routineAsks || (newest?.status === 'streaming' && newest.needsYou) ? 'needs-you' : activityOf(newest);
}

// Whether a reply waits for the person's approval, from its calls (a page builds its mark from the reply it hears of).
export const needsYouOf = (message: Pick<ChatMessage, 'status' | 'tools'>) =>
  message.status === 'streaming' && message.tools.some((call) => call.status === 'waiting');

// An answer to a request for approval (`POST /api/approvals/:id`).
// `always`: only on a card that offers it, which also sets the tool's rule to Allow. `computer`: only on a card that asks
// for a code: the person typed it on the assistant's computer instead.
export const ApprovalAnswerSchema = z.object({ decision: z.enum(['allow', 'always', 'deny', 'computer']) });

// A one-time code as a site takes it: without spaces, and with the digits of an Arabic or Persian keyboard as 0 to 9.
export const plainCode = (text: string) =>
  text
    .replace(/[\s\u200e\u200f]+/g, '')
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => String((digit.codePointAt(0) as number) & 0xf));
export const CodeAnswerSchema = z.object({
  code: z.string().max(100).transform(plainCode).pipe(z.string().min(1).max(64)),
});

export function activityOf(newest: ReplyMark | null): AssistantActivity {
  if (newest?.status === 'streaming') return 'working';
  if (newest?.status === 'failed') return 'couldnt-finish';
  if (newest?.status === 'stopped') return 'paused';
  return 'ready';
}

// Replies in the chat's order, and the tries of one reply in theirs.
const markOrder = (a: ReadMark, b: ReadMark) => a.seq - b.seq || a.attempt - b.attempt;

// The newest reply as a page knows it, with a reply that arrives: events and answers come in any order, so an older
// reply or try never takes the place of a newer one, and a try that has ended stays ended.
export function laterReply(current: ReplyMark | null, next: ReplyMark): ReplyMark {
  if (!current) return next;
  const order = markOrder(next, current);
  if (order !== 0) return order > 0 ? next : current;
  return current.status !== 'streaming' ? current : next;
}

export function laterRead(current: ReadMark, next: ReadMark): ReadMark {
  const reply = markOrder(next, current) > 0 ? next : current;
  const routineSeq = Math.max(current.routineSeq ?? 0, next.routineSeq ?? 0);
  return routineSeq > (reply.routineSeq ?? 0) ? { ...reply, routineSeq } : reply;
}

// A reply that ended, complete or failed, after the person last looked. One they stopped is not news to them.
export function isUnread(newest: ReplyMark | null, read: ReadMark, routineSeq = 0): boolean {
  if (routineSeq > (read.routineSeq ?? 0)) return true;
  return Boolean(newest && (newest.status === 'complete' || newest.status === 'failed') && markOrder(newest, read) > 0);
}

// An assistant's memory as its Memory page shows it: Basic's notes or Advanced's facts.
export type MemoryFact = {
  id: string;
  content: string;
  kind: 'fact' | 'preference';
  // Who saved it: the assistant in a reply, the assistant learning after one, the person, or Basic's notes.
  source: 'chat' | 'learned' | 'person' | 'notes';
  updatedAt: string;
};
export type MemoryView =
  | { mode: 'basic'; notes: string; used: number; max: number }
  | { mode: 'advanced'; facts: MemoryFact[] };

// An item of an assistant's open work: what it owes the person (`GET /api/assistants/:id/open-work`). Open items come
// first, oldest first; then done items, newest first. A done item leaves the list 30 days after it was done.
export type OpenWorkItem = {
  id: string;
  title: string;
  notes: string;
  status: 'open' | 'done';
  createdAt: string;
  doneAt: string | null;
  // Its reminder in Routines, while one is waiting or paused (an open item only).
  reminder?: RoutineSchedule;
};
// `timeZone`: the space's, in which the reminders' dates and times are read.
export type OpenWorkView = { items: OpenWorkItem[]; max: number; timeZone: string };
// The page's change of an item: tick it done, or open it again.
export const OpenWorkStatusSchema = z.object({ status: z.enum(['open', 'done']) });
