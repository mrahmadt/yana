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
// How many calls a round may make to read the person's plugins and the web, before it answers.
export const IDEA_READING_CALLS = 15;

// What an idea may be made from. A source that is off is not read.
// `plugins` and `web`: what a round reads by itself, with the tools of the person's plugins that only read and a
// search of the web.
export const IDEA_SOURCES = ['chats', 'memory', 'openWork', 'routines', 'files', 'aboutYou', 'plugins', 'web'] as const;
export type IdeaSource = (typeof IDEA_SOURCES)[number];

export const IDEAS_EVERY = ['off', 'weekly', 'threeDays', 'daily'] as const;
export type IdeasEvery = (typeof IDEAS_EVERY)[number];

// A person's settings for ideas. `model` null: the server's assistant model.
export const IdeasSettingsSchema = z.object({
  every: z.enum(IDEAS_EVERY),
  sourcesOff: z.array(z.enum(IDEA_SOURCES)).max(IDEA_SOURCES.length),
  // The person's plugins that are left out while Plugins is a source.
  pluginsOff: z.array(z.uuid()).max(200),
  model: ModelRefSchema.nullable(),
});
export type IdeasSettings = z.output<typeof IdeasSettingsSchema>;
export const IDEAS_DEFAULTS: IdeasSettings = { every: 'weekly', sourcesOff: [], pluginsOff: [], model: null };

// What the person's settings page reads: their settings, and whether the admin allows ideas on this server.
export type IdeasSettingsView = IdeasSettings & { allowed: boolean };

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
