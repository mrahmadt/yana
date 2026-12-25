import { readKey } from './backups/recovery-key';
import { restoreStep } from './backups/restore';
import { loadConfig } from './config';
import { createDb } from './db';
import { resetPassword } from './reset-password';
import { createSetupLink } from './setup/links';
import { newestRelease } from './updates/releases';

// Commands for the person who runs the server: `docker compose exec server yana <command>`.
const [command, email] = process.argv.slice(2);

if (command === 'setup-link') {
  const config = loadConfig();
  const { db, pool } = createDb(config.DATABASE_URL);
  const link = await createSetupLink(db, config.PUBLIC_URL);
  await pool.end();
  if (link) {
    console.log(`Open this private link to set up Yana (it works once, for one hour):\n\n  ${link}\n`);
  } else {
    console.log('Yana already has an admin account. Sign in instead.');
    process.exitCode = 1;
  }
} else if (command === 'reset-password' && email) {
  const { db, pool } = createDb(loadConfig().DATABASE_URL);
  const password = await resetPassword(db, email);
  await pool.end();
  if (password) {
    console.log(
      `The new password of ${email}:\n\n  ${password}\n\nEvery device of this person is signed out. Sign in, then change it in Settings, Sign-in and security.`,
    );
  } else {
    console.log(`Nobody on this server has the email address ${email}.`);
    process.exitCode = 1;
  }
} else if (command === 'restore' && email) {
  // Called by scripts/restore.sh. The first program of its container: it must end itself when it is told to stop.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => process.exit(130));
  process.exitCode = await restoreStep(loadConfig(), email, readKey(process.env.RECOVERY_KEY ?? ''));
} else if (command === 'latest-version') {
  // For scripts/update.sh, which reads the number.
  try {
    const release = await newestRelease();
    if (!release) throw new Error('GitHub lists no release of Yana.');
    console.log(release.version);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
} else {
  console.log('Usage: yana setup-link               Print a new private link for creating the admin account.');
  console.log('       yana reset-password <email>   Give a person a new password and sign them out everywhere.');
  process.exitCode = command ? 1 : 0;
}
