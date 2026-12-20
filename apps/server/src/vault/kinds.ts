import { randomUUID } from 'node:crypto';
import {
  ApiKeyInputSchema,
  type ApiKeyItem,
  apiKeyProblems,
  keyAddress,
  type LoginField,
  LoginInputSchema,
  loginProblems,
  siteAddress,
  type VaultItem,
  type VaultProblem,
  type VaultProblems,
} from '@app/contracts';
import { isPublicAddress } from '@app/search';
import { BadRequestException } from '@nestjs/common';
import type { vaultItems } from '../db/schema';
import { parseBody } from '../http';

// What each kind of item keeps in the open (`details`) and sealed, and how it is checked, saved and shown.

// The server's words for a problem; the web shows its own.
const SAID: Record<VaultProblem, string> = {
  titleMissing: 'Give it a title.',
  addressMissing: 'Enter the address of the service.',
  addressNotUrl: 'This is not a web address.',
  addressNotHttps: 'Use an address that starts with https://.',
  addressHasExtras: 'Use the address without a user name, a password, ? or #.',
  addressPrivate: 'This address is inside a network. Use the address of a service on the internet.',
  keyMissing: 'Paste the key.',
  keyLines: 'A key has no line breaks.',
  headerNameMissing: 'Enter the name of the header.',
  headerNameNotValid: 'This is not a header name.',
  headerNameNotAllowed: 'This header cannot carry a key.',
  basicUserMissing: 'Enter the user name.',
  headersNotValid: 'Check the fixed headers: each needs a name and a value, once.',
  moreNotValid: 'Check the other addresses: each must be an https address on the internet.',
  passwordMissing: 'Enter the password.',
  fieldsNotValid: 'Check the more fields: each needs a label, once, and a value.',
};

export type Row = Omit<typeof vaultItems.$inferSelect, 'userId' | 'spaceId' | 'sealed'>;
type KeyDetails = Pick<ApiKeyItem, 'sentAs' | 'headerName' | 'basicUser' | 'headers'>;
// A hidden field's value is in the sealed part only.
type LoginDetails = { more: string[]; username: string; fields: LoginField[] };
// A login's sealed part.
type LoginSecrets = { password: string; fields: Record<string, string> };

export function view(row: Row, except: string[] = []): VaultItem {
  const base = {
    id: row.id,
    title: row.title,
    note: row.note,
    address: row.address ?? '',
    except,
    ask: row.ask,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
  if (row.kind === 'login') {
    const details = row.details as LoginDetails;
    return { ...base, kind: 'login', more: details.more, username: details.username, fields: details.fields };
  }
  const details = row.details as KeyDetails;
  return {
    ...base,
    kind: 'apiKey',
    sentAs: details.sentAs,
    headerName: details.headerName ?? null,
    basicUser: details.basicUser ?? null,
    headers: details.headers ?? [],
    hint: row.hint,
  };
}

function refuse(problems: VaultProblems) {
  const first = Object.entries(problems)[0];
  if (first) throw new BadRequestException(`${first[0]}: ${SAID[first[1]]}`);
}

// The web tools' own test of an IP address, on top of the shared one.
const privateIp = (raw: string) => {
  const host = URL.parse(raw)?.hostname.replace(/^\[|\]$/g, '');
  return Boolean(host && /^[\d.]+$|:/.test(host) && !isPublicAddress(host));
};

// What an add or an edit saves. `sealed(old)`: the new sealed value from the old opened one (null when adding), or null
// to keep it as it is.
export type Prepared = {
  title: string;
  note: string;
  address: string;
  details: KeyDetails | LoginDetails;
  hint: string;
  replaced: boolean;
  value: (old: string | null) => string | null;
};

export function prepare(kind: VaultItem['kind'], body: unknown, old: { details: unknown } | null): Prepared {
  return kind === 'login'
    ? prepareLogin(body, old?.details as LoginDetails | undefined)
    : prepareKey(body, old !== null);
}

function prepareKey(body: unknown, editing: boolean): Prepared {
  const input = parseBody(ApiKeyInputSchema, body);
  input.headers = input.headers.filter(([name, value]) => name || value.trim());
  const problems = apiKeyProblems(input, editing);
  if (!problems.address && privateIp(input.address)) problems.address = 'addressPrivate';
  refuse(problems);
  const key = input.key || null;
  return {
    title: input.title,
    note: input.note,
    address: keyAddress(input.address) ?? input.address,
    details: {
      sentAs: input.sentAs,
      headerName: input.sentAs === 'header' ? (input.headerName ?? null) : null,
      basicUser: input.sentAs === 'basic' ? (input.basicUser ?? null) : null,
      headers: input.headers.map(([name, value]) => [name, value.trim()]),
    },
    hint: key ? [...key].slice(-4).join('') : '',
    replaced: key !== null,
    value: () => key,
  };
}

function prepareLogin(body: unknown, old: LoginDetails | undefined): Prepared {
  const input = parseBody(LoginInputSchema, body);
  input.more = input.more.filter(Boolean);
  input.fields = input.fields.filter((field) => field.label || field.value.trim() || field.id);
  const saved = old ? old.fields.filter((field) => field.secret).map((field) => field.id) : null;
  const problems = loginProblems(input, saved);
  if (!problems.address && privateIp(input.address)) problems.address = 'addressPrivate';
  if (!problems.more && input.more.some(privateIp)) problems.more = 'moreNotValid';
  refuse(problems);
  const own = new Set(old?.fields.map((field) => field.id));
  const fields = input.fields.map((field) => ({
    id: field.id && own.has(field.id) ? field.id : randomUUID(),
    label: field.label,
    secret: field.secret,
    value: field.value,
  }));
  const address = siteAddress(input.address) ?? input.address;
  return {
    title: input.title,
    note: input.note,
    address,
    details: {
      more: [...new Set(input.more.map((one) => siteAddress(one) ?? one))].filter((one) => one !== address),
      username: input.username,
      fields: fields.map(({ id, label, secret, value }) => ({
        id,
        label,
        secret,
        value: secret ? null : value.trim(),
      })),
    },
    hint: '',
    replaced: Boolean(input.password),
    // Always sealed again: hidden fields come, change and go.
    value: (opened) => {
      const before: LoginSecrets = opened ? JSON.parse(opened) : { password: '', fields: {} };
      const secrets: LoginSecrets = { password: input.password || before.password, fields: {} };
      for (const field of fields)
        if (field.secret) secrets.fields[field.id] = field.value || (before.fields[field.id] ?? '');
      return JSON.stringify(secrets);
    },
  };
}

// The value to show or copy, and the label of a hidden field, from an item's opened sealed value.
export function pick(row: Row, opened: string, field: string | undefined): { value: string; label: string | null } {
  if (row.kind !== 'login') {
    if (field) throw new BadRequestException('field: This item has no such field.');
    return { value: opened, label: null };
  }
  const secrets = JSON.parse(opened) as LoginSecrets;
  if (!field) return { value: secrets.password, label: null };
  const label = (row.details as LoginDetails).fields.find((one) => one.id === field && one.secret)?.label;
  const value = secrets.fields[field];
  if (label === undefined || value === undefined) throw new BadRequestException('field: This item has no such field.');
  return { value, label };
}
