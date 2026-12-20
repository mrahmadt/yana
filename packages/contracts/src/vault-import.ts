import { z } from 'zod';
import { addressProblem, type LoginInput, parseTotp, siteAddress, VAULT_LIMIT } from './vault';

// Importing logins from a CSV file exported by a password manager or a browser. The file is read in the browser; only
// the logins go to the server, which checks each again.

// The cells of a CSV text (RFC 4180): quoted cells may hold commas, quotes ("") and line breaks.
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const body = text.replace(/^﻿/, '');
  for (let n = 0; n < body.length; n++) {
    const char = body[n];
    if (quoted) {
      if (char === '"' && body[n + 1] === '"') {
        cell += '"';
        n++;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && body[n + 1] === '\n') n++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += char;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((one) => one.some((value) => value.trim()));
}

// Column names, lower case, of the exports of 1Password, Bitwarden, LastPass, Dashlane, Chrome, Edge, Firefox, Safari.
const COLUMNS = {
  title: ['title', 'name', 'account', 'item name'],
  address: ['url', 'login_uri', 'website', 'web site', 'uri', 'login url', 'address', 'urls'],
  username: ['username', 'login_username', 'user name', 'login', 'email', 'user', 'login name'],
  password: ['password', 'login_password'],
  totp: [
    'otpauth',
    'totp',
    'login_totp',
    'otp',
    'otpurl',
    'otp url',
    'one-time password',
    'otpsecret',
    'two factor secret',
  ],
  note: ['notes', 'note', 'extra', 'comments', 'comment'],
  type: ['type'],
} as const;
type Column = keyof typeof COLUMNS;

export type ImportSkip = 'notLogin' | 'noAddress' | 'notHttps' | 'insideNetwork' | 'noPassword' | 'duplicate';
export type ImportRow = { line: number; login: LoginInput & { totp?: string } };
export type ImportPlan = {
  // Whether the file has the columns of a login export: an address and a password.
  readable: boolean;
  logins: ImportRow[];
  skipped: { line: number; title: string; reason: ImportSkip }[];
  // Authenticator keys that could not be read; their logins come without them.
  badKeys: number;
};

const sameLogin = (address: string, username: string) => `${address}\n${username.trim().toLowerCase()}`;

// What a CSV file gives. `have`: the space's saved logins, by site and user name, which are skipped as duplicates.
export function planImport(text: string, have: { address: string; username: string }[]): ImportPlan {
  const [head = [], ...rows] = parseCsv(text);
  const names = head.map((name) => name.trim().toLowerCase());
  const at = Object.fromEntries(
    Object.entries(COLUMNS).map(([column, choices]) => [
      column,
      choices.map((choice) => names.indexOf(choice)).find((n) => n >= 0) ?? -1,
    ]),
  ) as Record<Column, number>;
  const plan: ImportPlan = { readable: at.address >= 0 && at.password >= 0, logins: [], skipped: [], badKeys: 0 };
  if (!plan.readable) return plan;
  const seen = new Set(have.map((one) => sameLogin(one.address, one.username)));
  for (const [n, cells] of rows.entries()) {
    const line = n + 2;
    const cell = (column: Column) => (at[column] >= 0 ? (cells[at[column]] ?? '').trim() : '');
    // A Bitwarden export lists cards and notes too; some exports list several addresses in one cell.
    const raw = cell('address').split(/[\s,]+/)[0] ?? '';
    const address = raw && !/^[a-z][a-z0-9+.-]*:/i.test(raw) ? `https://${raw}` : raw;
    const site = siteAddress(address);
    const title = (cell('title') || (site ? (URL.parse(site)?.host ?? '') : raw) || '').slice(0, 100);
    const skip = (reason: ImportSkip) => plan.skipped.push({ line, title: title || raw, reason });
    if (at.type >= 0 && cell('type') && cell('type').toLowerCase() !== 'login') {
      skip('notLogin');
      continue;
    }
    if (!raw) {
      skip('noAddress');
      continue;
    }
    const problem = addressProblem(address, true);
    if (problem === 'addressNotHttps') {
      skip('notHttps');
      continue;
    }
    if (problem === 'addressPrivate') {
      skip('insideNetwork');
      continue;
    }
    if (problem || !site) {
      skip('noAddress');
      continue;
    }
    if (!cell('password')) {
      skip('noPassword');
      continue;
    }
    const username = cell('username').slice(0, 200);
    const key = sameLogin(site, username);
    if (seen.has(key)) {
      skip('duplicate');
      continue;
    }
    seen.add(key);
    const totp = cell('totp');
    const keyRead = totp ? parseTotp(totp) !== null : false;
    if (totp && !keyRead) plan.badKeys++;
    plan.logins.push({
      line,
      login: {
        title: title || site,
        note: cell('note').slice(0, 1000),
        address: site,
        username,
        password: cell('password').slice(0, 1000),
        ...(keyRead && { totp }),
      },
    });
  }
  return plan;
}

export const VAULT_IMPORT_MAX = VAULT_LIMIT;
export const VaultImportSchema = z.object({ logins: z.array(z.unknown()).min(1).max(VAULT_IMPORT_MAX) });
// `duplicates`: already in the vault, or twice in the list; `failed`: refused by the server's checks.
export type VaultImportResult = { added: number; duplicates: number; failed: number };
