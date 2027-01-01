import { z } from 'zod';

// The vault of a space: what the person saves for its assistants. The API never returns a saved value.

export const VAULT_KINDS = ['login', 'apiKey', 'ssh', 'card', 'document', 'contact', 'variable', 'note'] as const;
export type VaultKind = (typeof VAULT_KINDS)[number];
export const VAULT_LIMIT = 1000;
export const VAULT_HEADERS = 10;

export const VAULT_SENT_AS = ['bearer', 'header', 'basic'] as const;
export type VaultSentAs = (typeof VAULT_SENT_AS)[number];

export const VAULT_MORE_ADDRESSES = 10;
export const VAULT_FIELDS = 8;

// What a card can allow for good, for one assistant and one item: signing in with a login, reading a contact, and, apart
// from each other, reading and changing something with an API key, and running commands with an SSH key.
export const VAULT_USES = ['login', 'contact', 'read', 'change', 'run'] as const;
export type VaultUse = (typeof VAULT_USES)[number];

type VaultBase = {
  id: string;
  title: string;
  note: string;
  address: string;
  // The assistants kept from it; every other assistant of the space may use it, also ones added later.
  except: string[];
  // Ask me each time: an assistant asks before each use.
  ask: boolean;
  // The assistants that no longer ask for a use, after Always allow on its card.
  always: { assistantId: string; use: VaultUse }[];
  // The day it stops working, YYYY-MM-DD, or null. A card's comes from its expiry month.
  expires: string | null;
  createdAt: string;
  updatedAt: string;
  // The website's icon, for a login or an API key in the vault's list: which one, so that a new one is read again.
  icon?: string;
};
export type ApiKeyItem = VaultBase & {
  kind: 'apiKey';
  sentAs: VaultSentAs;
  headerName: string | null;
  basicUser: string | null;
  headers: [string, string][];
  // The last four characters of the key.
  hint: string;
  // The name under which commands on the assistant's computer also get the key, or null (the default): the key never
  // enters the computer.
  commandVar: string | null;
};
// A field of a login beyond the user name and password. A hidden one's value is sealed and never sent back: null.
export type LoginField = { id: string; label: string; secret: boolean; value: string | null };
export type LoginItem = VaultBase & {
  kind: 'login';
  // Other sites where the same login works.
  more: string[];
  username: string;
  fields: LoginField[];
  // The authenticator key's code shape, when one is saved; the key is sealed.
  totp: { digits: number; period: number } | null;
  // How many backup codes are saved; they are sealed.
  backup: number;
};
export type CardBrand = 'visa' | 'mastercard' | 'amex' | 'discover' | 'diners' | 'jcb' | 'unionpay' | 'other';
export type CardItem = VaultBase & {
  kind: 'card';
  brand: CardBrand;
  // The last four digits of the number; the number is sealed.
  hint: string;
  // MM/YY.
  expiry: string;
  name: string;
  // Whether the security code is saved; it is sealed.
  cvc: boolean;
  // The contact item for billing, in the same vault, or null.
  contactId: string | null;
};
export type ContactItem = VaultBase & {
  kind: 'contact';
  name: string;
  email: string;
  phone: string;
  street: string;
  street2: string;
  city: string;
  region: string;
  postal: string;
  // An ISO 3166 two-letter code, or ''.
  country: string;
};
// A value for commands on the assistant's computer, by its name. The title is the name; the value is sealed.
export type VariableItem = VaultBase & {
  kind: 'variable';
  name: string;
  // The last four characters of the value.
  hint: string;
};
// Free text only the person sees: no assistant sees or uses it, so it has no access settings. The text is sealed.
export type NoteItem = VaultBase & { kind: 'note' };
// A key for one server, on which assistants run commands. The private key and its passphrase are sealed.
export type SshItem = VaultBase & {
  kind: 'ssh';
  // `address` is the server's name or IP address.
  port: number;
  username: string;
  // The public half, as the server's authorized_keys takes it.
  publicKey: string;
  passphrase: boolean;
  // The server's identity as the person confirmed it, or null: then nobody uses the key yet.
  fingerprint: string | null;
};
export const DOCUMENT_TYPES = ['passport', 'id', 'residence', 'driving', 'other'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
// The details of an identity document that are sealed. Dates are YYYY-MM-DD.
export const DOCUMENT_SEALED = ['number', 'given', 'family', 'birth', 'issued', 'authority'] as const;
export type DocumentSealed = (typeof DOCUMENT_SEALED)[number];
export type DocumentItem = VaultBase & {
  kind: 'document';
  type: DocumentType;
  // The country it is from, an ISO 3166 two-letter code, or ''.
  country: string;
  // Which sealed details are saved; their values are never sent.
  saved: DocumentSealed[];
};
export type VaultItem =
  | ApiKeyItem
  | SshItem
  | LoginItem
  | CardItem
  | DocumentItem
  | ContactItem
  | VariableItem
  | NoteItem;
// `finding`: Yana still looks for the icon of some of the websites.
export type VaultList = { items: VaultItem[]; limit: number; finding: boolean };

// The admin's setting: whether an outside service is asked for an icon that a website does not give itself.
export const SiteIconSettingsSchema = z.object({ outside: z.boolean() });
export type SiteIconSettings = z.output<typeof SiteIconSettingsSchema>;

const text = (max: number) => z.string().trim().max(max);
export const ApiKeyInputSchema = z.object({
  title: text(100),
  note: text(1000).default(''),
  address: text(2048),
  // Missing when an edit keeps the saved key.
  key: z.string().max(16_384).optional(),
  sentAs: z.enum(VAULT_SENT_AS),
  headerName: text(100).nullish(),
  basicUser: text(200).nullish(),
  headers: z
    .array(z.tuple([text(100), z.string().max(1000)]))
    .max(VAULT_HEADERS)
    .default([]),
  commandVar: z.string().max(100).nullable().default(null),
});
export type ApiKeyInput = z.input<typeof ApiKeyInputSchema>;

export const SshInputSchema = z.object({
  title: text(100),
  note: text(1000).default(''),
  address: text(253),
  port: z.coerce.number().int().default(22),
  username: text(100),
  // `make`: Yana makes a new key. Both missing when an edit keeps the saved key.
  make: z.boolean().default(false),
  key: z.string().max(32_768).optional(),
  // The passphrase of `key`.
  passphrase: z.string().max(1000).optional(),
});
export type SshInput = z.input<typeof SshInputSchema>;

export function sshProblems(input: z.output<typeof SshInputSchema>, editing: boolean): VaultProblems {
  const problems: VaultProblems = {};
  if (!input.title) problems.title = 'titleMissing';
  if (!input.address) problems.address = 'serverMissing';
  else if (!/^([\p{L}\p{N}]([\p{L}\p{N}._-]*[\p{L}\p{N}])?|[\da-f:.]*:[\da-f:.]*)$/iu.test(input.address))
    problems.address = 'serverNotValid';
  if (!(input.port >= 1 && input.port <= 65_535)) problems.port = 'portNotValid';
  if (!input.username) problems.username = 'basicUserMissing';
  else if (/\s/.test(input.username)) problems.username = 'usernameNotValid';
  if (!input.make && !input.key?.trim() && !editing) problems.key = 'sshKeyMissing';
  return problems;
}

// What Test connection found. `new`: signed in, and the person has not confirmed the server's identity yet. `changed`:
// it is not the identity the person confirmed, so Yana did not sign in.
export type SshTest = {
  result: 'ok' | 'new' | 'changed' | 'refused' | 'unreachable' | 'notFound' | 'notAllowed' | 'failed';
  fingerprint?: string;
  // The kind of the server's key, such as ssh-ed25519.
  type?: string;
};
export const SshTrustSchema = z.object({ fingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/) });

export const LoginInputSchema = z.object({
  title: text(100),
  note: text(1000).default(''),
  address: text(2048),
  more: z.array(text(2048)).max(VAULT_MORE_ADDRESSES).default([]),
  username: text(200).default(''),
  // Missing when an edit keeps the saved password.
  password: z.string().max(1000).optional(),
  // `id`: a saved field's, so that a hidden one left empty keeps its value. A hidden field's value is sealed.
  fields: z
    .array(z.object({ id: z.uuid().optional(), label: text(100), secret: z.boolean(), value: z.string().max(1000) }))
    .max(VAULT_FIELDS)
    .default([]),
  // A new authenticator key (the setup key, or the otpauth:// address of its QR code); missing keeps the saved one.
  totp: z.string().max(2048).optional(),
  // New backup codes, one per line; missing keeps the saved ones.
  backup: z.string().max(10_000).optional(),
  // What an edit removes.
  clear: z.array(z.enum(['totp', 'backup'])).default([]),
  // The person was told that an http address of their own network is not encrypted, and saves it anyway.
  unencrypted: z.boolean().default(false),
});
export type LoginInput = z.input<typeof LoginInputSchema>;

export const CardInputSchema = z.object({
  title: text(100),
  note: text(1000).default(''),
  // Missing when an edit keeps the saved number. Spaces and dashes are allowed.
  number: z.string().max(40).optional(),
  expiry: text(10),
  name: text(100).default(''),
  // Missing when an edit keeps the saved code.
  cvc: z.string().max(10).optional(),
  contactId: z.uuid().nullable().default(null),
  clear: z.array(z.literal('cvc')).default([]),
});
export type CardInput = z.input<typeof CardInputSchema>;

export const ContactInputSchema = z.object({
  title: text(100),
  note: text(1000).default(''),
  name: text(200),
  email: text(254).default(''),
  phone: text(40).default(''),
  street: text(200).default(''),
  street2: text(200).default(''),
  city: text(100).default(''),
  region: text(100).default(''),
  postal: text(20).default(''),
  country: z
    .string()
    .regex(/^([A-Z]{2})?$/)
    .default(''),
});
export type ContactInput = z.input<typeof ContactInputSchema>;

const day = z.union([z.literal(''), z.iso.date()]);
export const DocumentInputSchema = z.object({
  title: text(100),
  note: text(1000).default(''),
  type: z.enum(DOCUMENT_TYPES),
  country: z
    .string()
    .regex(/^([A-Z]{2})?$/)
    .default(''),
  // Each missing or empty when an edit keeps the saved one.
  number: text(50).default(''),
  given: text(200).default(''),
  family: text(200).default(''),
  birth: day.default(''),
  issued: day.default(''),
  authority: text(200).default(''),
  // What an edit removes.
  clear: z.array(z.enum(DOCUMENT_SEALED).exclude(['number'])).default([]),
});
export type DocumentInput = z.input<typeof DocumentInputSchema>;

export function documentProblems(input: z.output<typeof DocumentInputSchema>, editing: boolean): VaultProblems {
  const problems: VaultProblems = {};
  if (!input.title) problems.title = 'titleMissing';
  if (!input.number && !editing) problems.number = 'documentNumberMissing';
  // A day ahead of UTC is today somewhere.
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  for (const field of ['birth', 'issued'] as const)
    if (input[field] && (input[field] > tomorrow || input[field] < '1900')) problems[field] = 'dateNotPast';
  return problems;
}

// The digits of a card number, or null when the check digit (Luhn) is wrong.
export function cardDigits(raw: string): string | null {
  const digits = raw.replace(/[\s-]/g, '');
  if (!/^\d{12,19}$/.test(digits)) return null;
  let sum = 0;
  for (let k = 0; k < digits.length; k++) {
    let digit = Number(digits[digits.length - 1 - k]);
    if (k % 2) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return sum % 10 === 0 ? digits : null;
}

// The card's type from its first digits, also while the number is typed.
export function cardBrand(digits: string): CardBrand {
  if (/^4/.test(digits)) return 'visa';
  if (/^3[47]/.test(digits)) return 'amex';
  const four = Number(digits.slice(0, 4));
  if (/^5[1-5]/.test(digits) || (four >= 2221 && four <= 2720)) return 'mastercard';
  if (/^(6011|64[4-9]|65)/.test(digits)) return 'discover';
  if (/^(30[0-5]|3095|36|38|39)/.test(digits)) return 'diners';
  if (/^35(2[89]|[3-8])/.test(digits)) return 'jcb';
  if (/^62/.test(digits)) return 'unionpay';
  return 'other';
}

// MM/YY from what was typed (MM/YY, MM/YYYY, MMYY), or null.
export function cardExpiry(raw: string): string | null {
  const match = /^(\d{1,2})\s*[/-]?\s*(\d{2}|\d{4})$/.exec(raw.trim());
  if (!match) return null;
  const month = Number(match[1]);
  if (month < 1 || month > 12) return null;
  return `${String(month).padStart(2, '0')}/${(match[2] ?? '').slice(-2)}`;
}

export function cardProblems(input: z.output<typeof CardInputSchema>, editing: boolean): VaultProblems {
  const problems: VaultProblems = {};
  if (!input.title) problems.title = 'titleMissing';
  if (!input.number?.trim() && !editing) problems.number = 'numberMissing';
  else if (input.number?.trim() && !cardDigits(input.number)) problems.number = 'numberNotValid';
  if (!cardExpiry(input.expiry)) problems.expiry = 'expiryNotValid';
  if (input.cvc?.trim() && !/^\d{3,4}$/.test(input.cvc.trim())) problems.cvc = 'cvcNotValid';
  return problems;
}

export function contactProblems(input: z.output<typeof ContactInputSchema>): VaultProblems {
  const problems: VaultProblems = {};
  if (!input.title) problems.title = 'titleMissing';
  if (!input.name) problems.name = 'nameMissing';
  if (input.email && !z.email().safeParse(input.email).success) problems.email = 'emailNotValid';
  if (input.phone && !/^\+?[\d\s().-]{5,}$/.test(input.phone)) problems.phone = 'phoneNotValid';
  return problems;
}

export const VariableInputSchema = z.object({
  name: z.string().max(100),
  note: text(1000).default(''),
  // Missing when an edit keeps the saved value.
  value: z.string().max(16_384).optional(),
});
export type VariableInput = z.input<typeof VariableInputSchema>;

export const NoteInputSchema = z.object({
  title: text(100),
  // Missing when an edit keeps the saved text.
  text: z.string().max(20_000).optional(),
});
export type NoteInput = z.input<typeof NoteInputSchema>;

// Names the computer itself needs; a variable must not replace them.
const SYSTEM_VARIABLES = new Set([
  'PATH',
  'HOME',
  'USER',
  'SHELL',
  'PWD',
  'LANG',
  'TERM',
  'TMPDIR',
  'HOSTNAME',
  'TZ',
  'DISPLAY',
]);

// The problem with a command variable's name, or null.
export function variableNameProblem(name: string): VaultProblem | null {
  if (!name) return 'variableMissing';
  if (!/^[A-Z][A-Z0-9_]*$/.test(name)) return 'variableNotValid';
  if (SYSTEM_VARIABLES.has(name) || name.startsWith('LD_')) return 'variableReserved';
  return null;
}

export function variableProblems(input: z.output<typeof VariableInputSchema>, editing: boolean): VaultProblems {
  const problems: VaultProblems = {};
  const name = variableNameProblem(input.name);
  if (name) problems.name = name;
  if (!input.value && !editing) problems.value = 'valueMissing';
  return problems;
}

export function noteProblems(input: z.output<typeof NoteInputSchema>, editing: boolean): VaultProblems {
  const problems: VaultProblems = {};
  if (!input.title) problems.title = 'titleMissing';
  if (!input.text?.trim() && !editing) problems.text = 'textMissing';
  return problems;
}

// Sent with an add or an edit of any kind; a card's is taken from its expiry instead. Missing keeps the saved one.
export const VaultExpirySchema = z.object({ expires: z.iso.date().nullable().optional() });

// The last day of a card's MM/YY expiry month.
export function cardExpiryDay(expiry: string): string | null {
  const match = /^(\d{2})\/(\d{2})$/.exec(expiry);
  if (!match) return null;
  const year = 2000 + Number(match[2]);
  const month = Number(match[1]);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${match[1]}-${String(last).padStart(2, '0')}`;
}

// Whole days from `today` to `day`, both YYYY-MM-DD: 0 on the day, negative after it.
export function daysUntil(day: string, today: string): number {
  return Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000);
}

export const VAULT_SOON_DAYS = 14;
// The days before its end when an item is marked in the list: a document's as its reminder comes.
export const vaultSoonDays = (item: VaultItem) =>
  item.kind !== 'document' ? VAULT_SOON_DAYS : item.type === 'passport' ? 184 : 31;

// Copy an item to another space of the same person.
export const VaultCopySchema = z.object({ spaceId: z.uuid() });

// The card on which an assistant asks the person for an API key: the service as the assistant named it, filled in for
// the person to check or change, and the saved keys of the same site, which the person may give instead.
export type VaultKeyAsk = {
  spaceId: string;
  title: string;
  address: string;
  sentAs: VaultSentAs;
  headerName: string | null;
  basicUser: string | null;
  note: string;
  // Why the assistant needs it, in its words.
  reason: string;
  fits: { id: string; title: string }[];
};

// The card on which an assistant asks the person for a login. `kept`: logins of the same site that the assistant may not
// use, or that have expired: the person may change that instead.
export type VaultLoginAsk = {
  spaceId: string;
  title: string;
  address: string;
  username: string;
  reason: string;
  kept: { id: string; title: string; expired: boolean }[];
};

// The person's answer on those cards: a new key or login, saved as one added in the vault, or a saved key of the vault.
export const VaultKeyAnswerSchema = z.union([
  z.object({ use: z.uuid() }),
  z.object({ key: ApiKeyInputSchema }),
  z.object({ login: LoginInputSchema }),
]);
export type VaultKeyAnswer = z.input<typeof VaultKeyAnswerSchema>;

export const VAULT_BACKUP_CODES = 50;
export type Totp = { secret: string; algorithm: 'SHA1' | 'SHA256' | 'SHA512'; digits: 6 | 8; period: number };

// An authenticator key from its setup key or the otpauth:// address of its QR code, or null when it is not one.
export function parseTotp(raw: string): Totp | null {
  const text = raw.trim();
  let secret = text;
  let algorithm: Totp['algorithm'] = 'SHA1';
  let digits: Totp['digits'] = 6;
  let period = 30;
  if (/^otpauth:/i.test(text)) {
    const url = URL.parse(text);
    if (url?.host.toLowerCase() !== 'totp') return null;
    secret = url.searchParams.get('secret') ?? '';
    const named = (url.searchParams.get('algorithm') ?? 'SHA1').toUpperCase();
    if (named !== 'SHA1' && named !== 'SHA256' && named !== 'SHA512') return null;
    algorithm = named;
    const shown = Number(url.searchParams.get('digits') ?? 6);
    if (shown !== 6 && shown !== 8) return null;
    digits = shown;
    period = Number(url.searchParams.get('period') ?? 30);
    if (!Number.isInteger(period) || period < 15 || period > 120) return null;
  }
  secret = secret.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  if (!/^[A-Z2-7]{16,256}$/.test(secret)) return null;
  return { secret, algorithm, digits, period };
}

// Backup codes, one per line, without blank lines and repeats.
export function backupCodes(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ];
}

export const VaultAccessSchema = z.object({ except: z.array(z.uuid()).max(200), ask: z.boolean() });
export type VaultAccess = z.infer<typeof VaultAccessSchema>;

// What can be wrong with a form, by field. The web says it in its own words; the server in English.
export type VaultProblem =
  | 'titleMissing'
  | 'addressMissing'
  | 'addressNotUrl'
  | 'addressNotHttps'
  | 'addressHasExtras'
  | 'addressPrivate'
  | 'addressUnencrypted'
  | 'keyMissing'
  | 'keyLines'
  | 'headerNameMissing'
  | 'headerNameNotValid'
  | 'headerNameNotAllowed'
  | 'basicUserMissing'
  | 'headersNotValid'
  | 'moreNotValid'
  | 'passwordMissing'
  | 'fieldsNotValid'
  | 'totpNotValid'
  | 'backupNotValid'
  | 'numberMissing'
  | 'numberNotValid'
  | 'documentNumberMissing'
  | 'dateNotPast'
  | 'expiryNotValid'
  | 'cvcNotValid'
  | 'contactNotFound'
  | 'nameMissing'
  | 'emailNotValid'
  | 'phoneNotValid'
  | 'variableMissing'
  | 'variableNotValid'
  | 'variableReserved'
  | 'variableTaken'
  | 'valueMissing'
  | 'textMissing'
  | 'serverMissing'
  | 'serverNotValid'
  | 'portNotValid'
  | 'usernameNotValid'
  | 'sshKeyMissing'
  | 'keyNotSsh'
  | 'keyPublic'
  | 'passphraseMissing'
  | 'passphraseWrong';
export type VaultProblems = Partial<
  Record<
    | 'title'
    | 'address'
    | 'key'
    | 'headerName'
    | 'basicUser'
    | 'headers'
    | 'more'
    | 'password'
    | 'fields'
    | 'totp'
    | 'backup'
    | 'number'
    | 'expiry'
    | 'cvc'
    | 'contactId'
    | 'birth'
    | 'issued'
    | 'name'
    | 'email'
    | 'phone'
    | 'commandVar'
    | 'port'
    | 'username'
    | 'passphrase'
    | 'value'
    | 'text',
    VaultProblem
  >
>;

// An HTTP header name: a token.
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
// Headers that the request itself sets, or that would carry other credentials.
const NEVER = new Set(['host', 'cookie', 'content-length', 'connection', 'transfer-encoding', 'proxy-authorization']);
const LOCAL_NAMES = /(^|\.)(localhost|local|internal|lan|home\.arpa|intranet|corp)$/i;

// An IP address inside a network or of this machine: IPv4 private, loopback, link-local, carrier and unspecified
// ranges, and IPv6 loopback, unique-local and link-local. The server also applies the web tools' own test.
export function isInsideAddress(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase();
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (bare.includes(':'))
    return (
      bare === '::' || bare === '::1' || /^f[cd]/.test(bare) || /^fe[89ab]/.test(bare) || bare.startsWith('::ffff:')
    );
  return false;
}

// The address a key is sent to, kept as origin and path without a trailing slash. Null when it is not one.
export function keyAddress(raw: string): string | null {
  const url = URL.parse(raw.trim());
  if (!url) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

// A login's site, kept as its origin. Null when it is not an address.
export function siteAddress(raw: string): string | null {
  return URL.parse(raw.trim())?.origin ?? null;
}

// What is wrong with an https address on the internet, or null. `extras`: a key's address may not carry a query or a
// fragment; a login's site keeps only its origin, so they are dropped.
export function addressProblem(raw: string, extras = false): VaultProblem | null {
  const url = raw ? URL.parse(raw) : null;
  if (!raw) return 'addressMissing';
  if (!url?.hostname) return 'addressNotUrl';
  if (url.protocol !== 'https:') return 'addressNotHttps';
  if (url.username || url.password || (!extras && (url.search || url.hash))) return 'addressHasExtras';
  if (isInsideAddress(url.hostname) || !url.hostname.includes('.') || LOCAL_NAMES.test(url.hostname))
    return 'addressPrivate';
  return null;
}

// Whether a login's site is a device on the person's own network, such as a router: a private address, or a name that
// means nothing on the internet. Never the machine itself. It may also be without https (see `httpSites`).
export function isLocalSite(raw: string): boolean {
  const url = URL.parse(raw);
  if (!url?.hostname || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (/^[\d.]+$|:/.test(host)) return isInsideAddress(host) && !/^(0|127|169\.254)\.|^::|^fe[89ab]/.test(host);
  return !/(^|\.)localhost$/.test(host) && (!host.includes('.') || LOCAL_NAMES.test(host));
}
const siteProblem = (raw: string) => (isLocalSite(raw) ? null : addressProblem(raw, true));
// A login's sites without https, where what is typed can be read on the way.
export const httpSites = (login: { address: string; more?: string[] }) =>
  [login.address, ...(login.more ?? [])].flatMap((one) => {
    const site = siteAddress(one);
    return site?.startsWith('http:') ? [site] : [];
  });

export function loginProblems(
  input: z.output<typeof LoginInputSchema>,
  // The ids of the hidden fields that have a saved value; empty when adding.
  saved: string[] | null,
): VaultProblems {
  const problems: VaultProblems = {};
  if (!input.title) problems.title = 'titleMissing';
  const address = siteProblem(input.address);
  if (address) problems.address = address;
  if (input.more.some(siteProblem)) problems.more = 'moreNotValid';
  if (!input.password && !saved) problems.password = 'passwordMissing';
  const labels = new Set<string>();
  for (const field of input.fields) {
    const label = field.label.toLowerCase();
    const kept = field.secret && !field.value && field.id && saved?.includes(field.id);
    if (!field.label || labels.has(label) || (!field.value.trim() && !kept)) problems.fields = 'fieldsNotValid';
    labels.add(label);
  }
  if (input.totp?.trim() && !parseTotp(input.totp)) problems.totp = 'totpNotValid';
  if (input.backup !== undefined) {
    const codes = backupCodes(input.backup);
    if (codes.length > VAULT_BACKUP_CODES || codes.some((code) => code.length > 100))
      problems.backup = 'backupNotValid';
  }
  // Asked last, when the rest is right.
  if (!Object.keys(problems).length && !input.unencrypted && httpSites(input).length)
    problems.address = 'addressUnencrypted';
  return problems;
}

export function apiKeyProblems(input: z.output<typeof ApiKeyInputSchema>, editing: boolean): VaultProblems {
  const problems: VaultProblems = {};
  if (!input.title) problems.title = 'titleMissing';
  const address = addressProblem(input.address);
  if (address) problems.address = address;
  const key = input.key ?? '';
  if (!key && !editing) problems.key = 'keyMissing';
  else if (/[\r\n]/.test(key)) problems.key = 'keyLines';
  if (input.sentAs === 'header') {
    const name = input.headerName ?? '';
    if (!name) problems.headerName = 'headerNameMissing';
    else if (!TOKEN.test(name)) problems.headerName = 'headerNameNotValid';
    else if (NEVER.has(name.toLowerCase())) problems.headerName = 'headerNameNotAllowed';
  }
  if (input.sentAs === 'basic' && !input.basicUser) problems.basicUser = 'basicUserMissing';
  const own = input.sentAs === 'header' ? (input.headerName ?? '').toLowerCase() : 'authorization';
  const seen = new Set<string>();
  for (const [name, value] of input.headers) {
    const lower = name.toLowerCase();
    if (
      !TOKEN.test(name) ||
      NEVER.has(lower) ||
      lower === 'authorization' ||
      lower === own ||
      seen.has(lower) ||
      /[\r\n]/.test(value) ||
      !value.trim()
    )
      problems.headers = 'headersNotValid';
    seen.add(lower);
  }
  if (input.commandVar !== null) {
    const name = variableNameProblem(input.commandVar);
    if (name) problems.commandVar = name;
  }
  return problems;
}

// Confirm it's you: for this long after the password, values can be shown and copied.
export const VAULT_UNLOCK_MINUTES = 5;
export const VaultUnlockSchema = z.object({ password: z.string().min(1).max(1000) });
// `until`: an ISO time, or null when locked.
export type VaultUnlock = { until: string | null };
// `field`: a login's hidden field; without it, the item's own value (the key, the password).
// `field` may also be `totp` (the current code), `backup` (the backup codes), a card's `cvc`, an SSH key's `passphrase` or
// a sealed detail of a document. `again`: the code shown is renewed, which the history does not list again.
export const VaultValueSchema = z.object({
  for: z.enum(['show', 'copy']),
  field: z.union([z.uuid(), z.enum(['totp', 'backup', 'cvc', 'passphrase', ...DOCUMENT_SEALED])]).optional(),
  again: z.boolean().optional(),
});
// `left`: for a code, the seconds before it changes.
export type VaultValue = { value: string; left?: number };

export const VAULT_HISTORY = 20;
export const VAULT_EVENTS = [
  'added',
  'imported',
  'changed',
  'keyReplaced',
  'access',
  'shown',
  'copied',
  'copiedFrom',
  'copiedTo',
  'used',
  'trusted',
] as const;
// `field`: the label of the hidden field shown or copied; for `copiedFrom` and `copiedTo`, the other space's name; for
// `used`, the assistant, the method and the address, as "Nora: GET api.notion.com/v1/search".
export type VaultEvent = { id: string; what: (typeof VAULT_EVENTS)[number]; field: string | null; at: string };
