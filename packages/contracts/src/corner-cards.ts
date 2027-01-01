import { z } from 'zod';

// The small card in the corner of the app: one at a time, and it never blocks the page.

// The features that a card tells a person about when they do not use them yet, in the order they are shown.
export const FEATURE_TIPS = [
  'backups',
  'search',
  'phone',
  'notifications',
  'analytics',
  'routines',
  'plugins',
  'assistants',
  'voice',
  'pictures',
  'twoStep',
  'aboutYou',
  'remote',
  'spaces',
  'groups',
  'vault',
  'places',
] as const;
export type FeatureTip = (typeof FEATURE_TIPS)[number];

export type CornerCard =
  // For admins: a new version of Yana is ready.
  | { kind: 'update'; version: string; installed: string }
  // For everyone: help more people find Yana.
  | { kind: 'support' }
  // A feature the person does not use yet: once for each feature.
  | { kind: 'tip'; tip: FeatureTip };

export const CloseCardSchema = z.discriminatedUnion('kind', [
  // Closed: it comes back for a newer version.
  z.object({ kind: z.literal('update'), version: z.string().max(40) }),
  // Closed: it comes back after an update of Yana, 30 days later at the earliest.
  z.object({ kind: z.literal('support') }),
  // Used one of the ways to support Yana, on the card or on the About page: it never comes back.
  z.object({ kind: z.literal('supported') }),
  // Closed or opened: it never comes back.
  z.object({ kind: z.literal('tip'), tip: z.enum(FEATURE_TIPS) }),
]);
export type CloseCard = z.output<typeof CloseCardSchema>;
