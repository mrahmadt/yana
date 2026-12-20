import { z } from 'zod';

// The vault of a space: what the person saves for its assistants. The API never returns a saved value.

export const VAULT_KINDS = ['login', 'apiKey', 'card', 'contact', 'variable', 'note'] as const;
export type VaultKind = (typeof VAULT_KINDS)[number];
export const VAULT_LIMIT = 1000;
export const VAULT_HEADERS = 10;

export const VAULT_SENT_AS = ['bearer', 'header', 'basic'] as const;
export type VaultSentAs = (typeof VAULT_SENT_AS)[number];

export const VAULT_MORE_ADDRESSES = 10;
export const VAULT_FIELDS = 8;

type VaultBase = {
  id: string;
  title: string;
  note: string;
  address: string;
  // The assistants kept from it; every other assistant of the space may use it, also ones added later.
  except: string[];
  // Ask me each time: an assistant asks before each use.
  ask: boolean;
  createdAt: string;
  updatedAt: string;
};
export type ApiKeyItem = VaultBase & {
  kind: 'apiKey';
  sentAs: VaultSentAs;
  headerName: string | null;
  basicUser: string | null;
  headers: [string, string][];
  // The last four characters of the key.
  hint: string;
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
export type VaultItem = ApiKeyItem | LoginItem;
export type VaultList = { items: VaultItem[]; limit: number };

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
});
export type ApiKeyInput = z.input<typeof ApiKeyInputSchema>;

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
});
export type LoginInput = z.input<typeof LoginInputSchema>;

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
  | 'backupNotValid';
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
    | 'backup',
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

export function loginProblems(
  input: z.output<typeof LoginInputSchema>,
  // The ids of the hidden fields that have a saved value; empty when adding.
  saved: string[] | null,
): VaultProblems {
  const problems: VaultProblems = {};
  if (!input.title) problems.title = 'titleMissing';
  const address = addressProblem(input.address, true);
  if (address) problems.address = address;
  if (input.more.some((one) => addressProblem(one, true))) problems.more = 'moreNotValid';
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
  return problems;
}

// Confirm it's you: for this long after the password, values can be shown and copied.
export const VAULT_UNLOCK_MINUTES = 5;
export const VaultUnlockSchema = z.object({ password: z.string().min(1).max(1000) });
// `until`: an ISO time, or null when locked.
export type VaultUnlock = { until: string | null };
// `field`: a login's hidden field; without it, the item's own value (the key, the password).
// `field` may also be `totp` (the current code) or `backup` (the backup codes). `again`: the code shown is renewed, which
// the history does not list again.
export const VaultValueSchema = z.object({
  for: z.enum(['show', 'copy']),
  field: z.union([z.uuid(), z.enum(['totp', 'backup'])]).optional(),
  again: z.boolean().optional(),
});
// `left`: for a code, the seconds before it changes.
export type VaultValue = { value: string; left?: number };

export const VAULT_HISTORY = 20;
export const VAULT_EVENTS = ['added', 'imported', 'changed', 'keyReplaced', 'access', 'shown', 'copied'] as const;
// `field`: the label of the hidden field shown or copied, else null.
export type VaultEvent = { id: string; what: (typeof VAULT_EVENTS)[number]; field: string | null; at: string };
