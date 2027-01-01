import { z } from 'zod';
import { ModelRefSchema } from './models';

// The Ideas page: what Yana suggests that a person's assistants could do next, from the person's own things in a space.

// The pictures of an idea: the AI picks the closest name, and `idea` stands for the rest.
export const IDEA_PICTURES = [
  'idea',
  'calendar',
  'clock',
  'bell',
  'mail',
  'chat',
  'phone',
  'document',
  'folder',
  'checklist',
  'pencil',
  'book',
  'graduation',
  'briefcase',
  'chart',
  'money',
  'receipt',
  'wallet',
  'card',
  'bank',
  'shopping',
  'tag',
  'gift',
  'box',
  'truck',
  'home',
  'key',
  'tools',
  'plug',
  'car',
  'plane',
  'suitcase',
  'map',
  'train',
  'passport',
  'heart',
  'fitness',
  'bicycle',
  'food',
  'sleep',
  'medical',
  'baby',
  'family',
  'pet',
  'plant',
  'weather',
  'camera',
  'music',
  'film',
  'game',
  'computer',
  'code',
  'shield',
  'lock',
  'search',
  'globe',
  'language',
  'star',
  'party',
  'handshake',
  'megaphone',
] as const;
export type IdeaPicture = (typeof IDEA_PICTURES)[number];

// How many ideas the page holds, and for how long one stays.
export const IDEAS_MAX = 5;
export const IDEA_DAYS = 14;
// How many calls a round may make to read the person's plugins and the web, before it answers: Yana's own number, and
// the most that a person may set.
export const IDEA_READING_CALLS = 15;
export const IDEA_READING_CALLS_MAX = 50;

// What an idea may be made from. A source that is off is not read.
// `plugins` and `web`: what a round reads by itself, with the tools of the person's plugins that only read and a
// search of the web.
export const IDEA_SOURCES = ['chats', 'memory', 'openWork', 'routines', 'files', 'aboutYou', 'plugins', 'web'] as const;
export type IdeaSource = (typeof IDEA_SOURCES)[number];

export const IDEAS_EVERY = ['off', 'weekly', 'threeDays', 'daily'] as const;
export type IdeasEvery = (typeof IDEAS_EVERY)[number];

// How far back a round reads: chats, the text of files, and what it asks the plugins for.
export const IDEAS_RANGES = ['week', 'twoWeeks', 'month'] as const;
export type IdeasRange = (typeof IDEAS_RANGES)[number];
export const IDEAS_RANGE_DAYS: Record<IdeasRange, number> = { week: 7, twoWeeks: 14, month: 30 };

// A person's settings for the ideas of one space. `model` null: the server's assistant model.
export const IdeasSettingsSchema = z.object({
  every: z.enum(IDEAS_EVERY),
  model: ModelRefSchema.nullable(),
  // The most calls that read the plugins and the web in one round.
  readingCalls: z.number().int().min(1).max(IDEA_READING_CALLS_MAX),
  range: z.enum(IDEAS_RANGES),
  sourcesOff: z.array(z.enum(IDEA_SOURCES)).max(IDEA_SOURCES.length),
  // The person's plugins that are left out while Plugins is a source.
  pluginsOff: z.array(z.uuid()).max(200),
  // The assistants of the space that are left out: nothing of theirs is read, and no idea is made for them.
  assistantsOff: z.array(z.uuid()).max(200),
});
export type IdeasSettings = z.output<typeof IdeasSettingsSchema>;
export const IDEAS_DEFAULTS: IdeasSettings = {
  every: 'weekly',
  model: null,
  readingCalls: IDEA_READING_CALLS,
  range: 'twoWeeks',
  sourcesOff: [],
  pluginsOff: [],
  assistantsOff: [],
};

// How the last round of a space ended, and when (`at`). `running`: one is being made now, since `since`. Without an
// outcome and not running: a round that was broken off.
export type IdeasRound = {
  running: boolean;
  since: string | null;
  at: string | null;
  outcome: 'ideas' | 'none' | 'failed' | null;
};

// What the settings page of a space reads: the settings; whether the admin allows ideas on this server; the plugins
// that the space's assistants are connected to, and those assistants; whether the web can be searched; whether the
// model of the last round took no tools, so that it read no plugin and no page; and the last round.
export type IdeasSettingsView = IdeasSettings & {
  allowed: boolean;
  plugins: { id: string; name: string }[];
  assistants: { id: string; name: string }[];
  webSearch: boolean;
  noTools: boolean;
  round: IdeasRound;
};

// What Get ideas now answers: a round was started (or one is running since then), or why not: the page is full, or ideas are not
// made now (off, no model).
export type IdeasNow = { result: 'started'; since: string } | { result: 'full' | 'notReady' };

// The admin's setting for the whole server.
export const IdeasServerSettingsSchema = z.object({ off: z.boolean() });
export type IdeasServerSettings = z.output<typeof IdeasServerSettingsSchema>;

// What an idea rests on, and where its link leads.
export type IdeaLink =
  | { kind: 'message'; assistantId: string; messageId: string }
  | { kind: 'file'; fileId: string }
  | { kind: 'openWork' | 'memory' | 'routine'; assistantId: string }
  | { kind: 'aboutYou' }
  // About you of the space.
  | { kind: 'spaceAbout' }
  // What a round read by itself: an item of a plugin (a mail, an event, a file) by its own address, when the plugin
  // gave one, or a page that a search of the web found.
  | { kind: 'plugin'; plugin: string; url: string | null }
  | { kind: 'web'; url: string };

export type Idea = {
  id: string;
  assistantId: string;
  picture: IdeaPicture;
  title: string;
  // Two sentences. `linked` is the part of them that names the source, by its place in `text`.
  text: string;
  linked: { start: number; end: number; link: IdeaLink } | null;
  // The button's words, and the message it puts in the assistant's box.
  action: string;
  message: string;
  // Not seen by the person yet.
  fresh: boolean;
  createdAt: string;
};

// Whether ideas are made for the person in the space, and why not: they are off (the person's choice or the admin's),
// the model that the person chose is gone, no AI is connected, or the last try failed.
export type IdeasState = 'ready' | 'off' | 'notAllowed' | 'modelGone' | 'noAi' | 'failed';
export type IdeasPage = { state: IdeasState; ideas: Idea[] };

export const IdeasSeenSchema = z.object({ ids: z.array(z.uuid()).max(50) });
