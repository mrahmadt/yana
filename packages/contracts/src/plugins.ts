import { problem } from '@app/text';
import { z } from 'zod';
import { ConfigurationFieldsSchema, ImageSchema, LocalizedSchema, PlainTextSchema } from './configuration';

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
  name: z.string().max(SKILL_NAME_MAX).regex(SKILL_NAME, problem('validation.skillName')),
  description: z.string().trim().min(1, problem('validation.sayWhen')).max(SKILL_DESCRIPTION_MAX),
  instructions: z.string().trim().min(1, problem('validation.writeSkill')).max(SKILL_INSTRUCTIONS_MAX),
});
export type SkillInput = z.output<typeof SkillSchema>;

// A plugin the person writes: its name for people and its skills, each name once.
export const OwnPluginSchema = z.object({
  name: z.string().trim().min(1, problem('validation.typeName')).max(PLUGIN_NAME_MAX),
  skills: z
    .array(SkillSchema)
    .min(1)
    .max(PLUGIN_SKILLS_MAX)
    .refine((skills) => new Set(skills.map((skill) => skill.name)).size === skills.length, {
      message: problem('validation.sameSkillName'),
    }),
});
export type OwnPluginInput = z.output<typeof OwnPluginSchema>;

// `files`: the paths of the files beside the skill (from GitHub). `lastUsedAt`: when an assistant last loaded it.
export type PluginSkillView = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  files: string[];
  lastUsedAt?: string | null;
};

// What a call of a server's tool does: asks on the card, runs without asking, or the tool is not offered.
export const TOOL_RULES = ['ask', 'allow', 'block'] as const;
export type ToolRule = (typeof TOOL_RULES)[number];
export const ToolRuleSchema = z.object({ rule: z.enum(TOOL_RULES), accountId: z.uuid() });

// Account IDs map to tool restrictions. An empty inner map inherits the owner's rules.
export const PluginAssignmentSchema = z.strictObject({
  accounts: z.record(z.uuid(), z.record(z.uuid(), z.enum(['ask', 'block']))).optional(),
  installation: z
    .strictObject({
      image: ImageSchema,
      skills: z
        .array(SkillSchema.shape.name)
        .max(PLUGIN_SKILLS_MAX)
        .refine((names) => new Set(names).size === names.length),
    })
    .optional(),
});
export type PluginAccountGrants = NonNullable<z.infer<typeof PluginAssignmentSchema>['accounts']>;

// A server's tool. `id` and `rule` once it is saved (not in a preview).
export type PluginToolView = {
  name: string;
  description: string;
  readOnly: boolean;
  // Only the server's own views call it, not an assistant.
  onlyViews?: true;
  id?: string;
  // Its rule on each of the server's accounts, by account id.
  rules?: Record<string, ToolRule>;
};

// A plugin's program: a package of npm (`npx`) or PyPI (`uvx`) at one version, which runs on an assistant's computer; the
// command of it to run, when that is not its main one; and its arguments.
export const PluginProgramSchema = z.object({
  runner: z.enum(['npx', 'uvx']),
  package: z
    .string()
    .max(150)
    .regex(/^(@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*(\[[a-z0-9,._-]+\])?$/i),
  version: z
    .string()
    .max(60)
    .regex(/^\d[A-Za-z0-9.+!-]*$/),
  bin: z
    .string()
    .regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/)
    .optional(),
  args: z
    .array(z.string().max(1_000))
    .max(50)
    .refine((args) => JSON.stringify(args).length <= 2_500, { message: problem('validation.argumentsTooLong') }),
});
export type PluginProgram = z.output<typeof PluginProgramSchema>;
// A server that a package from GitHub names: its address, and the header it takes a key in, when the package says so; or
// the program it is, with the settings text that names it; or why Yana cannot use it. It is no connection: the person
// connects it as a server by address or a program, and every package that names the same one shares that one.
export type PackageServer = {
  name: string;
  address?: string;
  header?: string;
  program?: Omit<PluginProgram, 'version'> & { text: string };
  problem?: 'local' | 'incomplete' | 'address';
};

// What its page tells to run or to put in a settings file, as pasted.
export const ProgramReadSchema = z.object({ text: z.string().trim().min(1).max(10_000) });
// The program that a text names, at the version it says or else the newest; its page; and its variables, with the values
// that the text gives.
export type ProgramRead = { program: PluginProgram; page: string; variables: { name: string; value: string }[] };
const ProgramEnvSchema = z
  .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/, problem('validation.variableName')), z.string().max(4_000))
  .refine((env) => JSON.stringify(env).length <= 8_000, { message: problem('validation.valuesTooLong') });
// To try or add it: its variables, and the assistant whose computer tries it, which then uses it.
export const ProgramAddSchema = z.object({
  program: PluginProgramSchema,
  env: ProgramEnvSchema,
  assistantId: z.uuid(),
});
export type ProgramAddInput = z.output<typeof ProgramAddSchema>;
export type ProgramPreview = { name: string; tools: PluginToolView[]; more: boolean };

export type PluginView = {
  id: string;
  installation?: {
    target: string;
    image: string;
    policy: ManagedPolicy;
    selections: Record<string, string[]>;
    available?: boolean;
    keyState?: ManagedInstallation['keyState'];
  };
  kind: 'own' | 'github' | 'server';
  name: string;
  source: string;
  commit: string | null;
  // A package that was added from the catalog, whose versions it follows.
  listed?: true;
  // Why the catalog blocks it: assistants do not use it.
  blocked?: string;
  // The name of its picture in the catalog.
  icon?: string;
  skills: PluginSkillView[];
  // The servers a package from GitHub names.
  servers?: PackageServer[];
  // A server plugin's address, whether it is sent a key, the name the server gives itself and the last error a call
  // met; its tools.
  server?: {
    address: string;
    managed?: boolean;
    // Its accounts, oldest first: the label the person typed (empty while it is the only one) and whether a key is
    // saved.
    // `signIn`: the person signed in to it rather than giving a key; `needsSignIn`: its sign-in expired, or
    // the server refused its key.
    // `variables`: the names of a program's variables that have a value. `keyHeader`: the name of the header its key goes in.
    accounts: {
      id: string;
      label: string;
      hasKey: boolean;
      signIn: boolean;
      needsSignIn: boolean;
      variables?: string[];
      keyHeader?: string;
    }[];
    // A program on the assistant's computer rather than a server on the internet; `address` is then its page.
    program?: PluginProgram;
    serverName: string;
    lastError: string | null;
    lastErrorAt: string | null;
  };
  tools?: PluginToolView[];
  // The person's assistants that use it.
  assistants: string[];
  accountGrants?: Record<string, PluginAccountGrants>;
  createdAt: string;
  updatedAt: string;
};

// One plugin of a repository's list, as it was picked: the name the list gives it, and the skills it takes when the
// list names only some of its folder's.
const PickSchema = z.object({
  name: z.string().trim().max(PLUGIN_NAME_MAX).optional(),
  only: z.array(z.string().max(500)).max(200).optional(),
});
const CommitSchema = z.string().regex(/^[0-9a-f]{40}$/);

// A GitHub address to read a plugin from, with the commit and folder when a list gives them; and, to add it, the commit
// and folder its preview read.
export const GitHubAddressSchema = PickSchema.extend({
  address: z.string().trim().min(1).max(500),
  commit: CommitSchema.optional(),
  folder: z.string().max(500).optional(),
});
export type GitHubAddressInput = z.output<typeof GitHubAddressSchema>;
export const GitHubAddSchema = GitHubAddressSchema.extend({ commit: CommitSchema, folder: z.string().max(500) });
export type GitHubAddInput = z.output<typeof GitHubAddSchema>;

// A repository that lists many plugins, to pick one: `pick` reads it; null when it is not on GitHub.
export type GitHubListed = { name: string; description: string; from: string; pick: GitHubAddressInput | null };
export type GitHubList = { publisher: string; plugins: GitHubListed[]; more: boolean };

// What a GitHub address holds, before it is added: its skills (without their text), the servers it names, the parts Yana does not use, and
// what was left out and why.
export type GitHubPreview = {
  name: string;
  publisher: string;
  source: string;
  commit: string;
  folder: string;
  skills: { name: string; description: string; files: string[] }[];
  servers: PackageServer[];
  unused: string[];
  problems: string[];
};

// What a newer version of a package changes, before it is taken: the skills and servers that are new, changed or gone, with
// a skill's text before and after. `listed`: it is the catalog's version, else the newest on GitHub.
type Change = 'new' | 'changed' | 'gone';
type SkillText = { description: string; instructions: string };
export type PluginUpdate = {
  commit: string;
  folder: string;
  listed: boolean;
  skills: {
    name: string;
    change: Change;
    before?: SkillText;
    after?: SkillText;
    files: { path: string; change: Change }[];
  }[];
  servers: { server: PackageServer; change: Change }[];
  problems: string[];
};
// To take it: the commit and folder that were shown.
export const PluginUpdateSchema = GitHubAddSchema.pick({ commit: true, folder: true });
export type PluginUpdateInput = z.output<typeof PluginUpdateSchema>;

// One header for a key, as a server asks for it.
const KeyHeaderSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{1,100}$/, problem('validation.headerName'))
    .refine(
      (name) =>
        !/^(host|content-length|content-type|connection|transfer-encoding|accept|mcp-session-id|mcp-protocol-version)$/i.test(
          name,
        ),
      problem('validation.headerOfYana'),
    ),
  value: z.string().trim().min(1).max(4_000),
});

// A server by address, with one header for a key when it needs one.
export const ServerAddSchema = z.object({
  address: z.string().trim().min(1).max(500),
  header: KeyHeaderSchema.optional(),
  // A finished sign-in to use instead of a key.
  signIn: z.uuid().optional(),
});
export type ServerAddInput = z.output<typeof ServerAddSchema>;

// What a server holds, before it is added: its name and tools. `more`: it has more tools than Yana reads. `signIn`:
// it asks for a sign-in first (its tools are read after it); `selfRegister`: Yana can register itself there, else the
// person brings their own app's client ID.
export type ServerPreview = {
  name: string;
  address: string;
  tools: PluginToolView[];
  more: boolean;
  signIn?: { selfRegister: boolean };
};

// The server tools a reply offers directly, at most; above it, it finds and calls them through two tools, up to
// SERVER_TOOLS_FOUND_MAX. Changing either changes the tools of a reply that runs across the upgrade: use a DBOS patch.
export const SERVER_TOOLS_PER_REPLY = 20;
export const SERVER_TOOLS_FOUND_MAX = 2_000;

// What reading a server again found, against its saved tools: new, changed and gone ones. `seen` names what was read,
// for Accept to save exactly that.
export type ServerCheck = {
  changes: { name: string; change: 'new' | 'changed' | 'gone'; description: string }[];
  seen: string;
  // A program's other version, which Accept takes; its tools are read then.
  version?: string;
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
  .pipe(z.string().min(1, problem('validation.accountLabel')).max(ACCOUNT_LABEL_MAX));

// Another account of a server: its label, and its key header. `firstLabel`: a label for the only account so far, when
// it has none (with two, every account has one).
export const AccountAddSchema = z.object({
  label: AccountLabelSchema,
  header: KeyHeaderSchema.optional(),
  signIn: z.uuid().optional(),
  // A program's variables.
  env: ProgramEnvSchema.optional(),
  firstLabel: AccountLabelSchema.optional(),
});
export type AccountAddInput = z.output<typeof AccountAddSchema>;
export const AccountRenameSchema = z.object({ label: AccountLabelSchema });
// Another key for an account, in place of the one it has; for a program, all its variables.
export const AccountKeySchema = z.object({ header: KeyHeaderSchema.optional(), env: ProgramEnvSchema.optional() });
export type AccountKeyInput = z.output<typeof AccountKeySchema>;

// A sign-in to a server: its address, and the person's own app when they bring one (the client secret only for apps
// that have one).
export const SignInStartSchema = z.object({
  address: z.string().trim().min(1).max(500),
  client: z
    .object({ id: z.string().trim().min(1).max(500), secret: z.string().trim().max(2_000).optional() })
    .optional(),
  // Instead of `client`: the app that one of the person's accounts was signed in with.
  appOf: z.uuid().optional(),
});
export type SignInStartInput = z.output<typeof SignInStartSchema>;
// The page to open, and whether the person pastes the address it ends on (no public address to come back to).
export type SignInStart = { id: string; link: string; paste: boolean };
export type SignInStatus = { state: 'waiting' | 'done' | 'failed'; error: string | null };
// An app of the person's own that one of their accounts (`accountId`, of the plugin `plugin`) was signed in with, at the
// same sign-in service. `returnKnown`: it was registered with the return address of today. Its secret stays on the server.
export type SavedApp = { accountId: string; plugin: string; label: string; clientId: string; returnKnown: boolean };
// Where services send the person back, to register in their own app; with a server's address, also the saved apps that
// can sign in to it, and whether the catalog says that it needs an own app.
export type SignInReturn = { address: string; paste: boolean; apps: SavedApp[]; needsApp: boolean };
export const SignInPasteSchema = z.object({ address: z.string().trim().min(1).max(4_000) });
export const SignInAgainSchema = z.object({ signIn: z.uuid() });

const HttpsSchema = z.url({ protocol: /^https$/ }).max(500);

// How a person connects a server of the catalog: `self`: by signing in, as Yana registers itself there; `app`: with the
// client ID of an app they make as `url` tells, in `steps` when it has them; `key`: with a key they make at `url`, sent in `header` after `prefix`;
// `none`: nothing. `untried`: nobody has tried the sign-in with Yana yet. `link`: what the sign-in link needs besides the standard, as some services give a lasting sign-in only
// when asked for one.
const LinkSchema = z.record(z.string().regex(/^[a-z_]{1,40}$/), z.string().max(200)).optional();
const CatalogSignInSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('self'), link: LinkSchema, untried: z.boolean().optional() }),
  z.object({
    kind: z.literal('app'),
    url: HttpsSchema,
    link: LinkSchema,
    steps: z.array(z.string().min(1).max(300)).max(8).optional(),
  }),
  z.object({
    kind: z.literal('key'),
    url: HttpsSchema,
    header: z.string().regex(/^[A-Za-z0-9-]{1,100}$/),
    prefix: z.string().max(40).optional(),
  }),
  z.object({ kind: z.literal('none') }),
]);
export type CatalogSignIn = z.output<typeof CatalogSignInSchema>;

// The pictures beside what a plugin can do. Yana Cloud has the same list; one that this Yana does not know is a star.
export const PLUGIN_CAN_ICONS = [
  'star',
  'search',
  'message',
  'mail',
  'calendar',
  'clock',
  'file',
  'folder',
  'note',
  'table',
  'chart',
  'money',
  'cart',
  'people',
  'code',
  'image',
  'video',
  'sound',
  'map',
  'link',
  'shield',
  'tasks',
  'edit',
  'book',
  'globe',
] as const;
export type PluginCanIcon = (typeof PLUGIN_CAN_ICONS)[number];
// What an assistant can do with a plugin, in the words of the catalog: "Finds records", and one sentence.
const CanSchema = z.object({
  icon: z.enum(PLUGIN_CAN_ICONS).catch('star'),
  title: z.string().min(1).max(60),
  text: z.string().min(1).max(160),
});
export type PluginCan = z.output<typeof CanSchema>;

const ListingSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,64}$/),
  name: z.string().min(1).max(PLUGIN_NAME_MAX),
  summary: z.string().min(1).max(300),
  category: z.string().min(1).max(40),
  publisher: z.string().min(1).max(64),
  // `verified`: the server's address or the repository is the publisher's own.
  tier: z.enum(['verified', 'community']),
  homepage: HttpsSchema,
  // The name of its picture (`GET /api/plugins/icons/:name`). One of a kind that this Yana does not know is left out.
  icon: z
    .string()
    .regex(/^[0-9a-f]{32}\.(png|jpg|webp|svg|ico)$/)
    .optional()
    .catch(undefined),
  can: z.array(CanSchema).max(8).optional().catch(undefined),
});

const ServicesSchema = z
  .array(
    z
      .string()
      .max(64)
      .regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*\.v[1-9]\d*$/),
  )
  .min(1)
  .max(16);
const HostServicesSchema = z
  .strictObject({
    optional: ServicesSchema.optional(),
    required: ServicesSchema.optional(),
  })
  .refine(({ optional = [], required = [] }) => {
    const ids = [...optional, ...required];
    return ids.length > 0 && ids.length <= 16 && new Set(ids).size === ids.length;
  });
const CompanionSchema = z.strictObject({
  github: z.strictObject({
    address: z
      .string()
      .regex(
        /^https:\/\/github\.com\/[a-zA-Z0-9](?:-?[a-zA-Z0-9]){0,38}\/(?!\.{1,2}$)(?!.*\.git$)[a-zA-Z0-9._-]{1,100}$/,
      ),
    commit: CommitSchema,
    folder: z
      .string()
      .max(500)
      .refine(
        (folder) =>
          folder === '' ||
          folder.split('/').every((part) => /^[a-zA-Z0-9_.-]+$/.test(part) && part !== '.' && part !== '..'),
      ),
  }),
  skills: z.record(SkillSchema.shape.name, z.enum(['required', 'recommended', 'optional'])).refine((skills) => {
    const count = Object.keys(skills).length;
    return count > 0 && count <= PLUGIN_SKILLS_MAX;
  }),
});
// Only custom key headers. Reserve protocol, identity and routing names even under X-.
const ManagedKeyHeaderSchema = z
  .string()
  .max(64)
  .regex(/^X-[a-z0-9]+(?:-[a-z0-9]+)*-Key$/i)
  .refine(
    (name) =>
      !/(?:auth|forward|proxy|override|original|rewrite|rout|host|method|mcp|yana|protocol|real-ip|session|cookie|redirect|http|url|uri)/i.test(
        name,
      ),
  );
const SettingsSchema = z
  .record(
    z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
    z.strictObject({
      scope: z.literal('installation'),
      header: ManagedKeyHeaderSchema,
      tools: z
        .array(z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/))
        .min(1)
        .max(100)
        .refine((tools) => new Set(tools).size === tools.length),
      label: LocalizedSchema,
      help: LocalizedSchema,
    }),
  )
  .refine((settings) => Object.keys(settings).length === 1);
const HeadersSchema = z.tuple([
  z.strictObject({
    name: ManagedKeyHeaderSchema,
    description: PlainTextSchema,
    format: z.literal('string'),
    isRequired: z.literal(true),
    isSecret: z.literal(true),
  }),
]);
const warningVersion = z.int().positive();
const PolicySchema = z.strictObject({
  access: z.enum(['linked', 'installation']),
  pairingWarning: z.strictObject({ version: warningVersion, message: LocalizedSchema }).optional(),
  companion: CompanionSchema.optional(),
  settings: SettingsSchema.optional(),
  configuration: ConfigurationFieldsSchema.optional(),
  hostServices: HostServicesSchema.optional(),
  headers: HeadersSchema.optional(),
});
export type ManagedPolicy = z.output<typeof PolicySchema>;

function validPolicy({ access, companion, settings, configuration, headers, pairingWarning }: ManagedPolicy) {
  if (access === 'installation' && pairingWarning) return false;
  if (access !== 'installation' && (companion || settings || headers)) return false;
  for (const [id, field] of Object.entries(configuration ?? {})) {
    if (access === 'installation' && field.scope === 'account') return false;
    if (settings && Object.hasOwn(settings, id)) return false;
  }
  return (settings ? Object.values(settings)[0]?.header : undefined) === headers?.[0].name;
}

// A reviewed subset of MCP Registry server.json. Only the catalog can supply the
// image. The transport describes a listener inside the container, never a host URL to fetch.
const ListenerSchema = z
  .string()
  .regex(/^http:\/\/(?:127\.0\.0\.1|localhost):[1-9]\d{0,4}\/mcp$/)
  .refine((url) => Number(URL.parse(url)?.port) >= 1024);
const RegistryPackageSchema = z.strictObject({
  registryType: z.literal('oci'),
  identifier: ImageSchema,
  transport: z.strictObject({
    type: z.literal('streamable-http'),
    url: ListenerSchema,
    headers: PolicySchema.shape.headers,
  }),
});
const ManagedListingSchema = z.strictObject({
  ...ListingSchema.shape,
  access: PolicySchema.shape.access.optional(),
  pairingWarning: PolicySchema.shape.pairingWarning,
  companion: PolicySchema.shape.companion,
  settings: PolicySchema.shape.settings,
  configuration: PolicySchema.shape.configuration,
  hostServices: PolicySchema.shape.hostServices,
  managed: z.strictObject({
    $schema: z.literal('https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json'),
    name: z
      .string()
      .max(200)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9.-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
    description: z.string().min(1).max(100),
    version: z
      .string()
      .max(255)
      .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
    packages: z.tuple([RegistryPackageSchema]),
  }),
});
export type ManagedPlugin = z.output<typeof ManagedListingSchema>;
export function managedPolicy({
  access = 'linked',
  pairingWarning,
  companion,
  settings,
  configuration,
  hostServices,
  managed,
}: ManagedPlugin): ManagedPolicy {
  const { headers } = managed.packages[0].transport;
  return {
    access,
    ...(pairingWarning && { pairingWarning }),
    ...(companion && { companion }),
    ...(settings && { settings }),
    ...(configuration && { configuration }),
    ...(hostServices && { hostServices }),
    ...(headers && { headers }),
  };
}
export const ManagedPluginSchema = ManagedListingSchema.refine((entry) => validPolicy(managedPolicy(entry)));

// PostgreSQL jsonb may reorder keys at any depth. Array order remains significant.
function policyJson(policy: ManagedPolicy) {
  return JSON.stringify(policy, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
}
export function sameManagedPolicy(a: ManagedPolicy, b: ManagedPolicy): boolean {
  return policyJson(a) === policyJson(b);
}

// The person chooses a reviewed release. Only the catalog supplies its runtime settings.
const reviewed = z
  .array(z.strictObject(SkillSchema.shape))
  .max(PLUGIN_SKILLS_MAX)
  .refine((skills) => new Set(skills.map((skill) => skill.name)).size === skills.length)
  .optional();
export const ManagedInstallSchema = z.strictObject({ plugin: ListingSchema.shape.id, image: ImageSchema, reviewed });
const revision = z.int().min(0);
export const ManagedChangeSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('pause'), revision }),
  z.strictObject({ action: z.literal('enable'), revision }),
  z.strictObject({ action: z.literal('retry'), revision }),
  z.strictObject({ action: z.literal('reset'), revision, confirmDeleteData: z.literal(true) }),
  z.strictObject({ action: z.literal('upgrade'), revision, image: ImageSchema, reviewed }),
  z.strictObject({ action: z.literal('remove'), revision, deleteData: z.boolean() }),
]);
export type ManagedChange = z.output<typeof ManagedChangeSchema>;
export const ManagedPairSchema = z.union([
  z.strictObject({ revision, label: AccountLabelSchema, acceptedWarning: warningVersion.optional() }),
  z.strictObject({ revision, accountId: z.uuid(), acceptedWarning: warningVersion.optional() }),
]);
export type ManagedPair = z.output<typeof ManagedPairSchema>;
export type ManagedHandoff = { id: string; expiresAt: number };
export type ManagedInstallation = {
  id: string;
  policy?: ManagedPolicy;
  credentialRevision?: number;
  canSaveKey?: boolean;
  keyState?: 'missing' | 'saved' | 'rejected';
  plugin: string;
  image: string;
  revision: number;
  desired: 'running' | 'paused' | 'retain' | 'delete';
  state: 'pending' | 'running' | 'paused' | 'retained' | 'blocked' | 'failed' | 'starting' | 'attention';
  retryAt: string | null;
};
export type ManagedAccountStatus =
  | { result: 'unsupported' | 'unavailable' }
  | {
      result: 'ok';
      ready: boolean;
      state: 'connected' | 'disconnected' | 'reconnect' | 'unknown';
      supported: string[];
      granted: string[];
      pending: number;
    };

export type ManagedOverview = {
  configured: boolean;
  catalog: (Omit<ManagedPlugin, 'managed'> & { image: string; version: string; policy?: ManagedPolicy })[];
  installations: ManagedInstallation[];
};

const BlockedSchema = z.object({
  address: z.url({ protocol: /^https$/ }).max(500),
  reason: z.string().trim().min(1).max(300),
});
export type BlockedPlugin = z.output<typeof BlockedSchema>;

export function catalogBlocks(data: unknown): BlockedPlugin[] {
  const list = (data as { blocked?: unknown } | null)?.blocked;
  return Array.isArray(list) ? list.flatMap((entry) => BlockedSchema.safeParse(entry).data ?? []) : [];
}

export function blockedAddress(address: string, blocked: string): boolean {
  const [one, other] = [URL.parse(address), URL.parse(blocked)];
  if (!one || !other || one.origin !== other.origin) return false;
  const parts = one.pathname.split('/').filter(Boolean);
  return other.pathname
    .split('/')
    .filter(Boolean)
    .every((part, i) => parts[i] === part);
}

export function managedImageBlocked(image: string, blocked: BlockedPlugin[]) {
  const release = `https://${image}`;
  const repository = release.slice(0, release.indexOf('@'));
  return blocked.some(({ address }) => blockedAddress(repository, address) || blockedAddress(release, address));
}

// Both services apply the same rules to copies they download independently.
export function managedCatalog(data: unknown) {
  const file = data as { format?: unknown; plugins?: unknown; hidden?: unknown; blocked?: unknown } | null;
  if (file?.format !== 1 || !Array.isArray(file.plugins)) return null;
  const listed = file.plugins.length;
  const entries: unknown[] = [...file.plugins, ...(Array.isArray(file.hidden) ? file.hidden : [])];
  const counts = new Map<string, number>();
  const managed: ManagedPlugin[] = [];
  let recognized = false;
  for (const [at, entry] of entries.entries()) {
    if (!entry || typeof entry !== 'object') continue;
    if ('id' in entry && typeof entry.id === 'string') counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
    if (!('managed' in entry)) continue;
    const plugin = ManagedPluginSchema.safeParse(entry).data;
    if (!plugin) continue;
    recognized = true;
    if (at < listed) managed.push(plugin);
  }
  if (!recognized) return null;
  const blocked = catalogBlocks(file);
  if (
    (file.hidden !== undefined && !Array.isArray(file.hidden)) ||
    (file.blocked !== undefined && (!Array.isArray(file.blocked) || blocked.length !== file.blocked.length))
  )
    return [];
  return managed.filter(
    (plugin) => counts.get(plugin.id) === 1 && !managedImageBlocked(plugin.managed.packages[0].identifier, blocked),
  );
}

const installation = z.strictObject({
  owner: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_-]+$/),
  plugin: ListingSchema.shape.id,
});
export const ManagedRouteSchema = installation.extend({ image: ImageSchema });
export type ManagedRoute = z.output<typeof ManagedRouteSchema>;
export const ManagedCommandSchema = z.discriminatedUnion('action', [
  ManagedRouteSchema.extend({ action: z.literal('ensure'), policy: PolicySchema.refine(validPolicy).optional() }),
  installation.extend({ action: z.literal('status') }),
  installation.extend({ action: z.literal('stop') }),
  installation.extend({ action: z.literal('remove'), deleteData: z.boolean() }),
]);
export type ManagedCommand = z.output<typeof ManagedCommandSchema>;

// A plugin of the catalog that Yana Cloud publishes: one server by its address, or a package on GitHub at one commit.
// Fields that this Yana does not know are ignored.
export const CatalogPluginSchema = z.union([
  ListingSchema.extend({ signIn: CatalogSignInSchema, server: z.object({ address: HttpsSchema }) }),
  ListingSchema.extend({
    license: z.string().max(64).optional(),
    github: GitHubAddSchema.pick({ address: true, commit: true, folder: true }),
    holds: z.object({ skills: z.int().min(0), servers: z.int().min(0) }),
  }),
]);
export type CatalogPlugin = z.output<typeof CatalogPluginSchema>;

// `plugins` null: this server has no copy of the catalog yet. `off`: the admin turned it off.
export type PluginCatalog = { plugins: CatalogPlugin[] | null; off?: true };

// Asks Yana Cloud for a plugin that the catalog does not have. Only this name is sent.
export const PLUGIN_ASK_MAX = 60;
export const PluginAskSchema = z.object({ name: z.string().trim().min(2).max(PLUGIN_ASK_MAX) });

// A plugin that would help an assistant with what it is for, and why. `key`: the catalog's id, or the id of a plugin that
// the person added from elsewhere.
export type PluginSuggestion = { key: string; name: string; reason: string };
export const SUGGESTIONS_MAX = 3;
export const SUGGESTION_REASON_MAX = 160;
// A suggestion on a card of a reply ("plugin_suggest"), by its id; and how each stands, by id.
export type PluginSuggestionCard = PluginSuggestion & { id: string };
export type PluginSuggestionStatus = 'waiting' | 'enabled' | 'ignored';
export type PluginSuggestionStates = Record<string, PluginSuggestionStatus>;
// `enable`: the assistant was given the plugin.
export const PluginSuggestionAnswerSchema = z.object({ decision: z.enum(['enable', 'ignore']) });
// A skill the assistant wrote, on a card of a reply ("skill_suggest"). `title`: its name for people. `changes`: the
// person's own plugin whose skill it changes, and that skill as the assistant read it.
export type SkillDraft = SkillInput & { title: string };
export type SkillSuggestionCard = SkillDraft & { id: string; changes?: { pluginId: string; before: SkillDraft } };
// `replaced`: the assistant wrote it again on a later card. `pluginId`: the plugin a saved one is.
export type SkillSuggestionState = { status: 'waiting' | 'saved' | 'dismissed' | 'replaced'; pluginId: string | null };
export type SkillSuggestionStates = Record<string, SkillSuggestionState>;
// A skill that the assistant wrote and has not used for long, which it proposes to remove on a card of its look back.
// `since`: when it was last used, or saved. The answer is kept on the card.
export type SkillRemovalCard = {
  id: string;
  pluginId: string;
  name: string;
  title: string;
  since: string;
  decision?: 'removed' | 'kept';
};
export const SkillRemovalAnswerSchema = z.object({ decision: z.enum(['remove', 'keep']) });
// `plugin`: the skill as the person edited it; without it, as the card has it.
export const SkillSuggestionAnswerSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('save'), plugin: OwnPluginSchema.optional() }),
  z.object({ decision: z.literal('dismiss') }),
]);
export type SkillSuggestionAnswer = z.output<typeof SkillSuggestionAnswerSchema>;
export const PluginIgnoreSchema = z.object({ key: z.string().min(1).max(64) });

// What a view in the chat shows: the plugin and tool it is of, and what the call was given and gave. The page itself is
// GET /api/plugins/views/:id/page.
export type PluginViewData = {
  plugin: string;
  tool: string;
  input: Record<string, unknown>;
  result: Record<string, unknown>;
};

// A tool that a view calls, on its own server and account (`POST /api/plugins/views/:id/call`). `pressed`: the person has
// just pressed something. `allow`: their answer on the card, when the tool asks first.
export const ViewCallSchema = z.object({
  tool: z.string().min(1).max(500),
  arguments: z.record(z.string(), z.unknown()).default({}),
  pressed: z.boolean().default(false),
  allow: z.enum(['once', 'always']).optional(),
  configurationVersion: z.string().min(1).max(512).optional(),
});
export type ViewCallInput = z.input<typeof ViewCallSchema>;
// What the call gave; or `ask`: nothing ran, and the person is asked first. `again`: the tool is allowed, but it can
// change something and nobody pressed; `onlyViews`: no assistant uses it.
export type ViewCallAnswer =
  | { result: Record<string, unknown> }
  | { ask: { account?: string; again?: true; onlyViews?: true; onceOnly?: true; configurationVersion?: string } };

// The admin's settings for plugins; only what is given changes. `gitHubKey` null removes the key.
export const PluginSettingsSchema = z.object({
  catalog: z.boolean().optional(),
  gitHubKey: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .regex(/^[\x21-\x7e]+$/)
    .nullable()
    .optional(),
});
export type PluginSettingsInput = z.output<typeof PluginSettingsSchema>;
// `refused`: a key is saved, but GitHub no longer takes it.
export type PluginSettingsView = { catalog: boolean; gitHubKey: 'none' | 'saved' | 'refused' };
