import { COMPUTER_NETWORK_REASONS } from '@app/contracts';
import { z } from 'zod';

const ConfigSchema = z.object({
  DATABASE_URL: z.string().min(1),
  // Signs sessions.
  AUTH_SECRET: z.string().min(32),
  // Seals API keys and other secrets in the database: 32 bytes, base64.
  SECRETS_KEY: z.string().refine((value) => Buffer.from(value, 'base64').length === 32, 'must be 32 bytes in base64'),
  // The address people open, such as http://192.168.1.10:3000. Other addresses that reach this server can be added
  // to EXTRA_ORIGINS, separated by commas.
  PUBLIC_URL: z.url().transform((value) => new URL(value).origin),
  EXTRA_ORIGINS: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => new URL(item).origin),
    ),
  PORT: z.coerce.number().int().positive().default(3000),
  // The port with the server's own certificate, for the apps at home (remote/direct.service.ts), and the port of the
  // machine that leads to it.
  DIRECT_PORT: z.coerce.number().int().positive().default(3443),
  DIRECT_PUBLIC_PORT: z.coerce.number().int().positive().default(3443),
  // The name the installer asked for. Onboarding shows it and the admin can change it there.
  SERVER_NAME: z.string().trim().max(80).default('Yana'),
  YANA_CLOUD_URL: z.url().default('https://cloud.yana-assistants.com'),
  // Yana Cloud's relay, which passes notifications on to Apple and Google.
  YANA_PUSH_URL: z.url().default('https://push.yana-assistants.com'),
  MOBILE_DOWNLOAD_URL: z.url().default('https://yana-assistants.com/download'),
  WEB_DIR: z.string().optional(),
  KITES_DIR: z.string().optional(),
  // 'off' stops the daily download of model information (tests, offline servers). Any other value means 'on'.
  MODEL_CATALOG: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.enum(['on', 'off']))
    .catch('on'),
  // 'off' stops the daily check for a new version of Yana. Any other value means 'on'.
  UPDATE_CHECK: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.enum(['on', 'off']))
    .catch('on'),
  // 'release': installed from a release's files, so that ./install.sh update can replace them.
  YANA_INSTALL: z.enum(['release', 'source']).catch('source'),
  // The commit an image was built from (./install.sh); empty when it is not known.
  YANA_COMMIT: z
    .string()
    .regex(/^[0-9a-f]{7,40}(-dirty)?$/)
    .catch(''),
  // Where the model information comes from: 'models.dev', or 'litellm'. A missing or unknown value means models.dev.
  MODEL_CATALOG_SOURCE: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.enum(['models.dev', 'litellm']))
    .catch('models.dev'),
  // 'off' lets a page read open any public address that the AI writes, as before the rule. Any other value, or none,
  // keeps the rule: only an address that the person wrote in the chat or that a search returned is opened.
  // Where the assistants' files are kept: the files volume in the container.
  FILES_DIR: z.string().min(1).default('/data/files'),
  // Where backups are kept: the backup folder in the container. BACKUP_DIR is its path on the machine, for the page.
  BACKUP_DATA_DIR: z.string().min(1).default('/data/backups'),
  BACKUP_DIR: z.string().min(1).default('./backups'),
  WEB_ADDRESS_RULE: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.enum(['on', 'off']))
    .catch('on'),
  // The computer service (assistants' computers). No secret: computers are off on this server.
  COMPUTERS_URL: z.url().default('http://computers:4000'),
  COMPUTERS_SECRET: z.string().default(''),
  // 'restricted': scripts/restrict-computers.sh keeps computers off the server and its private network. It writes both
  // of these; the reason says why the network is open.
  COMPUTERS_NETWORK: z.enum(['open', 'restricted']).catch('open'),
  COMPUTERS_NETWORK_REASON: z.enum(COMPUTER_NETWORK_REASONS).nullable().catch(null),
  // 'on' offers a practice action that does nothing but ask for approval, for trying approvals. Any other value, or
  // none, keeps it off.
  APPROVAL_PRACTICE: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.enum(['on', 'off']))
    .catch('off'),
});

// `WEB_ALLOW_LOOPBACK`: the tests' fake web on this machine may be read; `APPROVAL_WAIT_MS`: how long a request for
// approval waits (7 days unless a test says less); `ASK_WAIT_MS`: how long one ask of another assistant may take (5
// minutes unless a test says less); `PG_DUMP`, `PG_RESTORE`: the whole commands that write and load the database,
// where a test has none of its own. Never set from the environment.
export type Config = z.output<typeof ConfigSchema> & {
  WEB_ALLOW_LOOPBACK?: boolean;
  APPROVAL_WAIT_MS?: number;
  ASK_WAIT_MS?: number;
  BACKGROUND_ASK_MS?: number;
  PG_DUMP?: string[];
  PG_RESTORE?: string[];
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Yana cannot start. Check these settings in .env:\n${problems.join('\n')}`);
  }
  return parsed.data;
}
