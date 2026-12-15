import { z } from 'zod';

// The API a Yana server uses to link itself to a Cloud account and manage its remote access.

const timestamp = z.iso.datetime({ offset: true });

export const InstallationNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value), 'must not contain control characters');

export const InstallationSchema = z.strictObject({
  id: z.uuid(),
  name: InstallationNameSchema,
  enabled: z.boolean(),
  // Where people reach this installation through the tunnel.
  publicUrl: z.url(),
  createdAt: timestamp,
});

export const UsageSchema = z.strictObject({
  usedBytes: z.number().int().nonnegative(),
  limitBytes: z.number().int().nonnegative(),
  resetAt: timestamp,
  paused: z.boolean(),
});

// POST /api/installation-links
export const LinkStartRequestSchema = z.strictObject({ name: InstallationNameSchema });
export const LinkStartSchema = z.strictObject({
  deviceCode: z.string(),
  userCode: z.string(),
  // Open this in a browser; the person signs in and approves the link.
  verificationUrl: z.url(),
  expiresAt: timestamp,
  pollAfterMs: z.number().int().positive(),
});

// POST /api/installation-links/poll. The credential is returned once; poll again and the link is gone.
export const LinkPollRequestSchema = z.strictObject({ deviceCode: z.string().min(1).max(256) });
export const LinkPollSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('pending') }),
  z.strictObject({
    status: z.literal('approved'),
    installation: InstallationSchema,
    // Send as `Authorization: Bearer <credential>` to the installation API and the tunnel.
    credential: z.string(),
    tunnelUrl: z.url(),
  }),
]);

// GET /api/installation (Bearer credential)
export const InstallationViewSchema = z.strictObject({ installation: InstallationSchema, usage: UsageSchema });

// PATCH /api/installation (Bearer credential) and PATCH /api/installations/:id (portal)
export const InstallationUpdateSchema = z
  .strictObject({ name: InstallationNameSchema.optional(), enabled: z.boolean().optional() })
  .refine((value) => value.name !== undefined || value.enabled !== undefined, 'nothing to change');

export type Installation = z.output<typeof InstallationSchema>;
export type Usage = z.output<typeof UsageSchema>;
export type LinkStart = z.output<typeof LinkStartSchema>;
export type LinkPoll = z.output<typeof LinkPollSchema>;
export type InstallationView = z.output<typeof InstallationViewSchema>;

const CREDENTIAL = /^yc_install_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[A-Za-z0-9_-]{43}$/;

// The installation ID inside a credential, or null when it is not one.
export function credentialInstallationId(credential: string): string | null {
  return CREDENTIAL.exec(credential)?.[1] ?? null;
}

// The address of an installation: the tunnel's host with `-<id>` after its first label, such as
// connect.yana-assistants.com → connect-<id>.yana-assistants.com.
export function installationOrigin(tunnelUrl: string, installationId: string): string {
  const url = new URL(tunnelUrl);
  const [first, ...rest] = url.hostname.split('.');
  url.hostname = [`${first}-${installationId}`, ...rest].join('.');
  return url.origin;
}

// The installation ID a request's Host header names, or null for any other host.
export function installationIdFromHost(tunnelUrl: string, host: string): string | null {
  const url = new URL(tunnelUrl);
  const [first, ...rest] = url.hostname.split('.');
  const port = url.port ? `:${url.port}` : '';
  const pattern = new RegExp(
    `^${first}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\.${rest.join('\\.')}${port}$`,
  );
  return pattern.exec(host.toLowerCase())?.[1] ?? null;
}
