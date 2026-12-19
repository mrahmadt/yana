import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

type Headers = (name: string) => string | undefined;
const TOLERANCE_SECONDS = 300;
const SHORT_BYTES = 32 * 1024;

const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);
const strictBase64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

// GitHub: `sha256=` and the hex HMAC-SHA256 of the exact body, keyed with the secret as written.
export function githubSigned(secret: string, header: string | undefined, raw: Buffer) {
  const hex = /^sha256=([0-9a-f]{64})$/.exec(header ?? '')?.[1];
  if (!hex) return false;
  return same(Buffer.from(hex, 'hex'), createHmac('sha256', secret).update(raw).digest());
}

// Standard Webhooks (also under the `svix-` names): any `v1,` signature of `{id}.{timestamp}.{body}` keyed with the
// decoded `whsec_` secret, sent within five minutes. Gives the signed message ID.
export function standardSigned(secret: string, header: Headers, raw: Buffer, now = Date.now()) {
  const names = header('webhook-id') !== undefined ? 'webhook' : 'svix';
  const id = header(`${names}-id`);
  const timestamp = header(`${names}-timestamp`);
  const signatures = header(`${names}-signature`);
  if (!id || id.length > 200 || id.includes('.') || !timestamp || !signatures) return null;
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(Math.floor(now / 1000) - Number(timestamp)) > TOLERANCE_SECONDS)
    return null;
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  const expected = createHmac('sha256', key)
    .update(Buffer.concat([Buffer.from(`${id}.${timestamp}.`), raw]))
    .digest();
  const found = signatures.split(' ').some((entry) => {
    const value = /^v1,(.+)$/.exec(entry)?.[1];
    return !!value && strictBase64.test(value) && same(Buffer.from(value, 'base64'), expected);
  });
  return found ? id : null;
}

// GitHub event names that may reach the run; GitHub does not sign its headers.
const GITHUB_EVENTS = new Set([
  'push',
  'pull_request',
  'pull_request_review',
  'pull_request_review_comment',
  'issues',
  'issue_comment',
  'release',
  'workflow_run',
  'check_run',
  'check_suite',
  'deployment',
  'deployment_status',
  'create',
  'delete',
  'star',
  'fork',
  'discussion',
  'discussion_comment',
  'ping',
]);
export const githubEvent = (name: string | undefined) => (name && GITHUB_EVENTS.has(name) ? name : null);

// GitHub sends a ping, signed like any event, when the hook is made.
export function githubPing(event: string | null, body: string) {
  if (event !== 'ping') return false;
  try {
    const payload = JSON.parse(body);
    return typeof payload?.zen === 'string' && payload?.hook_id !== undefined;
  } catch {
    return false;
  }
}

export const bodyDigest = (raw: Buffer) => createHash('sha256').update(raw).digest('hex');

// What a run reads of a GitHub event: its API addresses go (most of its size), the repository, organization and
// people keep their names and page, and what is still over 32 KiB is cut with a note.
export function githubShort(body: string) {
  let text = body;
  try {
    text = JSON.stringify(slim(JSON.parse(body)));
  } catch {
    // Not JSON: cut as it is.
  }
  const bytes = Buffer.from(text);
  if (bytes.length <= SHORT_BYTES) return text;
  const kept = bytes
    .subarray(0, SHORT_BYTES)
    .toString('utf8')
    .replace(/\uFFFD+$/, '');
  const more = Math.ceil((bytes.length - Buffer.byteLength(kept)) / 1024);
  return `${kept}\n[Shortened: ${more} KB more not shown]`;
}

const KEPT = ['name', 'login', 'full_name', 'html_url'];
const isAccount = (value: Record<string, unknown>) =>
  typeof value.login === 'string' && typeof value.type === 'string' && 'node_id' in value;
const isRepository = (value: Record<string, unknown>) =>
  typeof value.full_name === 'string' && 'owner' in value && 'node_id' in value;

function slim(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map((item) => slim(item));
  if (!value || typeof value !== 'object') return value;
  const object = value as Record<string, unknown>;
  if (['repository', 'organization', 'sender'].includes(key) || isAccount(object) || isRepository(object))
    return Object.fromEntries(KEPT.filter((name) => name in object).map((name) => [name, object[name]]));
  return Object.fromEntries(
    Object.entries(object)
      .filter(([name]) => name === 'html_url' || !name.endsWith('_url'))
      .map(([name, item]) => [name, slim(item, name)]),
  );
}
