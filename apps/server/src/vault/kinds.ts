import { randomUUID } from 'node:crypto';
import {
  ApiKeyInputSchema,
  type ApiKeyItem,
  apiKeyProblems,
  backupCodes,
  CardInputSchema,
  type CardItem,
  ContactInputSchema,
  type ContactItem,
  cardBrand,
  cardDigits,
  cardExpiry,
  cardExpiryDay,
  cardProblems,
  contactProblems,
  DOCUMENT_SEALED,
  DocumentInputSchema,
  type DocumentItem,
  type DocumentSealed,
  documentProblems,
  keyAddress,
  type LoginField,
  LoginInputSchema,
  loginProblems,
  NoteInputSchema,
  noteProblems,
  parseTotp,
  SshInputSchema,
  type SshItem,
  siteAddress,
  sshProblems,
  type Totp,
  VariableInputSchema,
  type VaultItem,
  type VaultProblem,
  type VaultProblems,
  variableProblems,
} from '@app/contracts';
import { isPublicAddress } from '@app/search';
import { BadRequestException } from '@nestjs/common';
import type { vaultItems } from '../db/schema';
import { parseBody } from '../http';
import { makeKey, readKey, type SshSecrets } from './ssh';
import { totpCode } from './totp';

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
  totpNotValid: 'This is not an authenticator key.',
  backupNotValid: 'Use at most 50 backup codes, one per line.',
  numberMissing: 'Enter the card number.',
  numberNotValid: 'This card number is not valid.',
  documentNumberMissing: 'Enter the number of the document.',
  dateNotPast: 'Enter a day in the past.',
  expiryNotValid: 'Enter the expiry as MM/YY.',
  cvcNotValid: 'The security code has 3 or 4 digits.',
  contactNotFound: 'Choose a contact of this vault.',
  nameMissing: 'Enter the name.',
  emailNotValid: 'This is not an email address.',
  phoneNotValid: 'This is not a phone number.',
  variableMissing: 'Enter the variable name.',
  variableNotValid: 'Use capital letters, digits and _, starting with a letter.',
  variableReserved: 'The computer needs this name for itself. Choose another.',
  variableTaken: 'This vault already gives commands a variable with this name.',
  valueMissing: 'Enter the value.',
  textMissing: 'Write the text.',
  serverMissing: 'Enter the name or IP address of the server.',
  serverNotValid: 'Enter only the name or IP address of the server.',
  portNotValid: 'A port is a number from 1 to 65535.',
  usernameNotValid: 'A user name has no spaces.',
  sshKeyMissing: 'Paste the private key.',
  keyNotSsh: 'This is not a private SSH key.',
  keyPublic: 'This is a public key. Paste the private one.',
  passphraseMissing: 'This key has a passphrase. Enter it.',
  passphraseWrong: 'This is not the passphrase of the key.',
  fieldsNotValid: 'Check the more fields: each needs a label, once, and a value.',
};

export type Row = Omit<typeof vaultItems.$inferSelect, 'userId' | 'spaceId' | 'sealed' | 'remindedFor'>;
type KeyDetails = Pick<ApiKeyItem, 'sentAs' | 'headerName' | 'basicUser' | 'headers'> & { commandVar?: string | null };
type VariableDetails = { name: string };
type NoteDetails = Record<string, never>;
export type SshDetails = Pick<SshItem, 'port' | 'username' | 'publicKey' | 'passphrase' | 'fingerprint'>;
type CardDetails = Pick<CardItem, 'brand' | 'expiry' | 'name' | 'cvc' | 'contactId'>;
export type DocumentDetails = Pick<DocumentItem, 'type' | 'country' | 'saved'>;
// A document's sealed part.
export type DocumentSecrets = Partial<Record<DocumentSealed, string>>;
type ContactDetails = Omit<ContactItem, keyof VaultItemBase | 'kind'>;
type VaultItemBase = Omit<
  ApiKeyItem,
  'kind' | 'sentAs' | 'headerName' | 'basicUser' | 'headers' | 'hint' | 'commandVar'
>;
// A hidden field's value is in the sealed part only.
export type LoginDetails = {
  more: string[];
  username: string;
  fields: LoginField[];
  totp?: { digits: number; period: number } | null;
  backup?: number;
};
// A login's sealed part.
type LoginSecrets = { password: string; fields: Record<string, string>; totp?: Totp; backup?: string[] };

export function view(row: Row, except: string[] = [], always: VaultItem['always'] = []): VaultItem {
  const base = {
    id: row.id,
    title: row.title,
    note: row.note,
    address: row.address ?? '',
    except,
    ask: row.ask,
    always,
    expires: row.expiresOn ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
  if (row.kind === 'card') {
    const details = row.details as CardDetails;
    return { ...base, kind: 'card', ...details, contactId: details.contactId ?? null, hint: row.hint };
  }
  if (row.kind === 'document') return { ...base, kind: 'document', ...(row.details as DocumentDetails) };
  if (row.kind === 'contact') return { ...base, kind: 'contact', ...(row.details as ContactDetails) };
  if (row.kind === 'variable')
    return { ...base, kind: 'variable', name: (row.details as VariableDetails).name, hint: row.hint };
  if (row.kind === 'ssh') return { ...base, kind: 'ssh', ...(row.details as SshDetails) };
  // No assistant sees or uses a note, whatever its rows say.
  if (row.kind === 'note') return { ...base, kind: 'note', except: [], ask: false };
  if (row.kind === 'login') {
    const details = row.details as LoginDetails;
    return {
      ...base,
      kind: 'login',
      more: details.more,
      username: details.username,
      fields: details.fields,
      totp: details.totp ?? null,
      backup: details.backup ?? 0,
    };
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
    commandVar: details.commandVar ?? null,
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
  details:
    | KeyDetails
    | LoginDetails
    | CardDetails
    | DocumentDetails
    | ContactDetails
    | VariableDetails
    | NoteDetails
    | SshDetails;
  // The name under which commands get the value, which must be the only one of its vault; null when none.
  variable: string | null;
  // Set by the kind itself (a card's, from its expiry); otherwise the body's `expires` is used.
  expires?: string | null;
  hint: string;
  replaced: boolean;
  value: (old: string | null) => string | null;
};

export function prepare(
  kind: VaultItem['kind'],
  body: unknown,
  old: { details: unknown; address: string | null } | null,
): Prepared {
  if (kind === 'login') return prepareLogin(body, old?.details as LoginDetails | undefined);
  if (kind === 'card') return prepareCard(body, old?.details as CardDetails | undefined);
  if (kind === 'document') return prepareDocument(body, old?.details as DocumentDetails | undefined);
  if (kind === 'contact') return prepareContact(body);
  if (kind === 'variable') return prepareVariable(body, old !== null);
  if (kind === 'note') return prepareNote(body, old !== null);
  if (kind === 'ssh') return prepareSsh(body, old && { ...(old.details as SshDetails), address: old.address });
  return prepareKey(body, old !== null);
}

function prepareSsh(body: unknown, old: (SshDetails & { address: string | null }) | null): Prepared {
  const input = parseBody(SshInputSchema, body);
  refuse(sshProblems(input, old !== null));
  const read = input.make ? makeKey() : input.key?.trim() ? readKey(input.key, input.passphrase) : null;
  if (read && 'problem' in read)
    refuse({ [read.problem.startsWith('passphrase') ? 'passphrase' : 'key']: read.problem });
  const key = read && 'key' in read ? read : null;
  const address = input.address.toLowerCase();
  const passphrase = input.make ? undefined : input.passphrase || undefined;
  const same = old?.address === address && old.port === input.port;
  return {
    title: input.title,
    note: input.note,
    address,
    details: {
      port: input.port,
      username: input.username,
      publicKey: key?.publicKey ?? old?.publicKey ?? '',
      passphrase: key ? passphrase !== undefined : (old?.passphrase ?? false),
      // Another server has another identity, to be confirmed anew.
      fingerprint: same ? old.fingerprint : null,
    },
    variable: null,
    hint: '',
    replaced: key !== null,
    value: () => key && JSON.stringify({ key: key.key, passphrase } satisfies SshSecrets),
  };
}

function prepareVariable(body: unknown, editing: boolean): Prepared {
  const input = parseBody(VariableInputSchema, body);
  refuse(variableProblems(input, editing));
  const value = input.value || null;
  return {
    title: input.name,
    note: input.note,
    address: '',
    details: { name: input.name },
    variable: input.name,
    hint: value ? [...value].slice(-4).join('') : '',
    replaced: value !== null,
    value: () => value,
  };
}

function prepareNote(body: unknown, editing: boolean): Prepared {
  const input = parseBody(NoteInputSchema, body);
  refuse(noteProblems(input, editing));
  const text = input.text?.trim() ? input.text : null;
  return {
    title: input.title,
    note: '',
    address: '',
    details: {},
    variable: null,
    hint: '',
    replaced: text !== null,
    value: () => text,
  };
}

// A card's sealed part.
type CardSecrets = { number: string; cvc?: string };

function prepareCard(body: unknown, old: CardDetails | undefined): Prepared {
  const input = parseBody(CardInputSchema, body);
  refuse(cardProblems(input, old !== undefined));
  const digits = input.number?.trim() ? cardDigits(input.number) : null;
  const cvc = input.cvc?.trim() || null;
  const clearCvc = input.clear.includes('cvc');
  return {
    title: input.title,
    note: input.note,
    address: '',
    details: {
      brand: digits ? cardBrand(digits) : (old?.brand ?? 'other'),
      expiry: cardExpiry(input.expiry) ?? input.expiry,
      name: input.name,
      cvc: cvc !== null || (!clearCvc && (old?.cvc ?? false)),
      contactId: input.contactId,
    },
    variable: null,
    expires: cardExpiryDay(cardExpiry(input.expiry) ?? input.expiry),
    hint: digits ? digits.slice(-4) : '',
    replaced: digits !== null,
    value: (opened) => {
      const before: CardSecrets = opened ? JSON.parse(opened) : { number: '' };
      const secrets: CardSecrets = { number: digits ?? before.number };
      const keptCvc = cvc ?? (clearCvc ? undefined : before.cvc);
      if (keptCvc) secrets.cvc = keptCvc;
      return JSON.stringify(secrets);
    },
  };
}

function prepareDocument(body: unknown, old: DocumentDetails | undefined): Prepared {
  const input = parseBody(DocumentInputSchema, body);
  refuse(documentProblems(input, old !== undefined));
  const clear = new Set<DocumentSealed>(input.clear);
  // A new value wins over keeping or removing the saved one.
  const kept = (field: DocumentSealed) => !input[field] && !clear.has(field) && old?.saved.includes(field);
  return {
    title: input.title,
    note: input.note,
    address: '',
    details: {
      type: input.type,
      country: input.country,
      saved: DOCUMENT_SEALED.filter((field) => input[field] || kept(field)),
    },
    variable: null,
    hint: '',
    replaced: Boolean(input.number),
    value: (opened) => {
      const before: DocumentSecrets = opened ? JSON.parse(opened) : {};
      const secrets: DocumentSecrets = {};
      for (const field of DOCUMENT_SEALED) {
        const value = input[field] || (kept(field) ? before[field] : undefined);
        if (value) secrets[field] = value;
      }
      return JSON.stringify(secrets);
    },
  };
}

function prepareContact(body: unknown): Prepared {
  const input = parseBody(ContactInputSchema, body);
  refuse(contactProblems(input));
  const { title, note, ...details } = input;
  return { title, note, address: '', details, variable: null, hint: '', replaced: false, value: () => '' };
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
      commandVar: input.commandVar,
    },
    variable: input.commandVar,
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
  const totp = input.totp?.trim() ? parseTotp(input.totp) : null;
  const backup = input.backup === undefined ? null : backupCodes(input.backup);
  const clear = new Set(input.clear);
  // A new value wins over keeping or removing the saved one.
  const totpShape = totp
    ? { digits: totp.digits, period: totp.period }
    : clear.has('totp')
      ? null
      : (old?.totp ?? null);
  const backupCount = backup?.length ? backup.length : clear.has('backup') ? 0 : (old?.backup ?? 0);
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
      totp: totpShape,
      backup: backupCount,
    },
    variable: null,
    hint: '',
    replaced: Boolean(input.password),
    // Always sealed again: hidden fields come, change and go.
    value: (opened) => {
      const before: LoginSecrets = opened ? JSON.parse(opened) : { password: '', fields: {} };
      const secrets: LoginSecrets = { password: input.password || before.password, fields: {} };
      for (const field of fields)
        if (field.secret) secrets.fields[field.id] = field.value || (before.fields[field.id] ?? '');
      const keptTotp = totp ?? (totpShape ? before.totp : undefined);
      if (keptTotp) secrets.totp = keptTotp;
      const keptBackup = backup?.length ? backup : backupCount ? before.backup : undefined;
      if (keptBackup?.length) secrets.backup = keptBackup;
      return JSON.stringify(secrets);
    },
  };
}

// The value to show or copy, and what the history names: a hidden field's label, `@totp` or `@backup`.
export function pick(
  row: Row,
  opened: string,
  field: string | undefined,
): { value: string; label: string | null; left?: number } {
  if (row.kind === 'contact') throw new BadRequestException('field: A contact has nothing hidden.');
  if (row.kind === 'card') {
    const card = JSON.parse(opened) as CardSecrets;
    if (!field) return { value: card.number, label: null };
    if (field === 'cvc' && card.cvc) return { value: card.cvc, label: '@cvc' };
    throw new BadRequestException('field: This card has no such field.');
  }
  if (row.kind === 'document') {
    const name = DOCUMENT_SEALED.find((one) => one === (field ?? 'number'));
    const value = name && (JSON.parse(opened) as DocumentSecrets)[name];
    if (!value) throw new BadRequestException('field: This document has no such field.');
    return { value, label: name === 'number' ? null : `@${name}` };
  }
  if (row.kind === 'ssh') {
    const secrets = JSON.parse(opened) as SshSecrets;
    if (!field) return { value: secrets.key, label: null };
    if (field === 'passphrase' && secrets.passphrase) return { value: secrets.passphrase, label: '@passphrase' };
    throw new BadRequestException('field: This key has no such field.');
  }
  if (row.kind !== 'login') {
    if (field) throw new BadRequestException('field: This item has no such field.');
    return { value: opened, label: null };
  }
  const secrets = JSON.parse(opened) as LoginSecrets;
  if (!field) return { value: secrets.password, label: null };
  if (field === 'totp') {
    if (!secrets.totp) throw new BadRequestException('field: This login has no authenticator key.');
    const { code, left } = totpCode(secrets.totp);
    return { value: code, label: '@totp', left };
  }
  if (field === 'backup') {
    if (!secrets.backup?.length) throw new BadRequestException('field: This login has no backup codes.');
    return { value: secrets.backup.join('\n'), label: '@backup' };
  }
  const label = (row.details as LoginDetails).fields.find((one) => one.id === field && one.secret)?.label;
  const value = secrets.fields[field];
  if (label === undefined || value === undefined) throw new BadRequestException('field: This item has no such field.');
  return { value, label };
}
