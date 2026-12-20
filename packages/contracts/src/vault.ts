import { z } from 'zod';

// The vault of a space: what the person saves for its assistants. The API never returns a saved value.

export const VAULT_KINDS = ['login', 'apiKey', 'card', 'contact', 'variable', 'note'] as const;
export type VaultKind = (typeof VAULT_KINDS)[number];
export const VAULT_LIMIT = 1000;
export const VAULT_HEADERS = 10;

export const VAULT_SENT_AS = ['bearer', 'header', 'basic'] as const;
export type VaultSentAs = (typeof VAULT_SENT_AS)[number];

export type VaultItem = {
  id: string;
  kind: 'apiKey';
  title: string;
  note: string;
  address: string;
  sentAs: VaultSentAs;
  headerName: string | null;
  basicUser: string | null;
  headers: [string, string][];
  // The last four characters of the key.
  hint: string;
  // The assistants kept from it; every other assistant of the space may use it, also ones added later.
  except: string[];
  // Ask me each time: an assistant asks before each use.
  ask: boolean;
  createdAt: string;
  updatedAt: string;
};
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
  | 'headersNotValid';
export type VaultProblems = Partial<
  Record<'title' | 'address' | 'key' | 'headerName' | 'basicUser' | 'headers', VaultProblem>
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

export function apiKeyProblems(input: z.output<typeof ApiKeyInputSchema>, editing: boolean): VaultProblems {
  const problems: VaultProblems = {};
  if (!input.title) problems.title = 'titleMissing';
  const url = input.address ? URL.parse(input.address) : null;
  if (!input.address) problems.address = 'addressMissing';
  else if (!url?.hostname) problems.address = 'addressNotUrl';
  else if (url.protocol !== 'https:') problems.address = 'addressNotHttps';
  else if (url.username || url.password || url.search || url.hash) problems.address = 'addressHasExtras';
  else if (isInsideAddress(url.hostname) || !url.hostname.includes('.') || LOCAL_NAMES.test(url.hostname))
    problems.address = 'addressPrivate';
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
export const VaultValueSchema = z.object({ for: z.enum(['show', 'copy']) });
export type VaultValue = { value: string };

export const VAULT_HISTORY = 20;
export const VAULT_EVENTS = ['added', 'changed', 'keyReplaced', 'access', 'shown', 'copied'] as const;
export type VaultEvent = { id: string; what: (typeof VAULT_EVENTS)[number]; at: string };
