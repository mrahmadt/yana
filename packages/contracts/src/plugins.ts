import { z } from 'zod';

// Skills follow the Agent Skills standard (agentskills.io): a name of lowercase letters, digits and single hyphens,
// none at the start or end, up to 64 characters; a description of when to use it, up to 1,024.
export const SKILL_NAME_MAX = 64;
export const SKILL_DESCRIPTION_MAX = 1_024;
// A loaded skill is given whole, so its instructions are kept short enough to fit beside the conversation.
export const SKILL_INSTRUCTIONS_MAX = 30_000;
export const PLUGIN_SKILLS_MAX = 50;
export const PLUGINS_MAX = 200;
export const PLUGIN_NAME_MAX = 64;

export const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// A skill's name from a name for people: "Weekly report" → "weekly-report". Empty when nothing usable is left.
export function skillNameOf(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SKILL_NAME_MAX)
    .replace(/-+$/, '');
}

export const SkillSchema = z.object({
  name: z
    .string()
    .max(SKILL_NAME_MAX)
    .regex(SKILL_NAME, 'Use lowercase letters, digits and single hyphens, with no hyphen at the start or end'),
  description: z.string().trim().min(1, 'Say when to use it').max(SKILL_DESCRIPTION_MAX),
  instructions: z.string().trim().min(1, 'Write the instructions').max(SKILL_INSTRUCTIONS_MAX),
});
export type SkillInput = z.output<typeof SkillSchema>;

// A plugin the person writes: its name for people and its skills, each name once.
export const OwnPluginSchema = z.object({
  name: z.string().trim().min(1, 'Type a name').max(PLUGIN_NAME_MAX),
  skills: z
    .array(SkillSchema)
    .min(1)
    .max(PLUGIN_SKILLS_MAX)
    .refine((skills) => new Set(skills.map((skill) => skill.name)).size === skills.length, {
      message: 'Two skills have the same name',
    }),
});
export type OwnPluginInput = z.output<typeof OwnPluginSchema>;

// `files`: the paths of the files beside the skill (from GitHub).
export type PluginSkillView = { id: string; name: string; description: string; instructions: string; files: string[] };

// A tool of a server, as the person added it. `leftOut`: why it is not offered to assistants, or null.
// What a call of a server's tool does: asks on the card, runs without asking, or the tool is not offered.
export const TOOL_RULES = ['ask', 'allow', 'block'] as const;
export type ToolRule = (typeof TOOL_RULES)[number];
export const ToolRuleSchema = z.object({ rule: z.enum(TOOL_RULES), accountId: z.uuid() });

// A server's tool. `id` and `rule` once it is saved (not in a preview).
export type PluginToolView = {
  name: string;
  description: string;
  readOnly: boolean;
  leftOut: string | null;
  id?: string;
  // Its rule on each of the server's accounts, by account id.
  rules?: Record<string, ToolRule>;
};

export type PluginView = {
  id: string;
  kind: 'own' | 'github' | 'server';
  name: string;
  source: string;
  commit: string | null;
  skills: PluginSkillView[];
  // A server plugin's address, whether it is sent a key, the name the server gives itself and the last error a call
  // met; its tools.
  server?: {
    address: string;
    // Its accounts, oldest first: the label the person typed (empty while it is the only one) and whether a key is
    // saved.
    accounts: { id: string; label: string; hasKey: boolean }[];
    serverName: string;
    lastError: string | null;
    lastErrorAt: string | null;
  };
  tools?: PluginToolView[];
  // The person's assistants that use it.
  assistants: string[];
  createdAt: string;
  updatedAt: string;
};

// A GitHub address to read skills from, and, to add them, the commit and folder its preview read.
export const GitHubAddressSchema = z.object({ address: z.string().trim().min(1).max(500) });
export const GitHubAddSchema = GitHubAddressSchema.extend({
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  folder: z.string().max(500),
});

// What a GitHub address holds, before it is added: its skills (without their text), the parts Yana does not use, and
// what was left out and why.
export type GitHubPreview = {
  name: string;
  publisher: string;
  source: string;
  commit: string;
  folder: string;
  skills: { name: string; description: string; files: string[] }[];
  unused: string[];
  problems: string[];
};

// One header for a key, as a server asks for it.
const KeyHeaderSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{1,100}$/, 'Use letters, digits and hyphens in the header name')
    .refine(
      (name) =>
        !/^(host|content-length|content-type|connection|transfer-encoding|accept|mcp-session-id|mcp-protocol-version)$/i.test(
          name,
        ),
      'This header is set by Yana itself',
    ),
  value: z.string().trim().min(1).max(4_000),
});

// A server by address, with one header for a key when it needs one.
export const ServerAddSchema = z.object({
  address: z.string().trim().min(1).max(500),
  header: KeyHeaderSchema.optional(),
});
export type ServerAddInput = z.output<typeof ServerAddSchema>;

// What a server holds, before it is added: its name and tools. `more`: it has more tools than Yana reads.
export type ServerPreview = { name: string; address: string; tools: PluginToolView[]; more: boolean };

// The server tools a reply offers, at most.
export const SERVER_TOOLS_PER_REPLY = 20;

// What reading a server again found, against its saved tools: new, changed and gone ones. `seen` names what was read,
// for Accept to save exactly that.
export type ServerCheck = {
  changes: { name: string; change: 'new' | 'changed' | 'gone'; description: string; leftOut: string | null }[];
  seen: string;
};
export const ServerAcceptSchema = z.object({ seen: z.string().regex(/^[0-9a-f]{64}$/) });

// An account's label: what the person calls it, and what the assistant names it by.
export const ACCOUNT_LABEL_MAX = 40;
const AccountLabelSchema = z
  .string()
  .transform((text) =>
    text
      .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
  .pipe(z.string().min(1, 'Give the account a label').max(ACCOUNT_LABEL_MAX));

// Another account of a server: its label, and its key header. `firstLabel`: a label for the only account so far, when
// it has none (with two, every account has one).
export const AccountAddSchema = z.object({
  label: AccountLabelSchema,
  header: KeyHeaderSchema.optional(),
  firstLabel: AccountLabelSchema.optional(),
});
export type AccountAddInput = z.output<typeof AccountAddSchema>;
export const AccountRenameSchema = z.object({ label: AccountLabelSchema });
