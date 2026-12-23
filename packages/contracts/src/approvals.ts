import { z } from 'zod';
import type { VaultKind, VaultUse } from './vault';

// When a person's assistants ask before they act, in every space: Ask (a card, except for what is always allowed), Auto
// (a model checks each action against the person's own words, and the card comes when it is not sure), or Never ask.
export const APPROVAL_MODES = ['ask', 'auto', 'never'] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];
export const ApprovalModeSchema = z.object({ mode: z.enum(APPROVAL_MODES) });

// Something the person always allowed: a tool of a plugin on an account (`account`: its name, when there are several),
// or a use of a vault item by an assistant.
export type AlwaysAllowed =
  | {
      kind: 'tool';
      pluginId: string;
      plugin: string;
      toolId: string;
      tool: string;
      accountId: string;
      account?: string;
    }
  | {
      kind: 'vault';
      spaceId: string;
      space: string;
      itemId: string;
      title: string;
      itemKind: VaultKind;
      assistantId: string;
      assistant: string;
      use: VaultUse;
    };
// `check`: the name of the model that checks actions for Auto, or null when the server has none.
export type ApprovalsView = { mode: ApprovalMode; check: string | null; always: AlwaysAllowed[] };
