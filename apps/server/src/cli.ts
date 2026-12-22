import { loadConfig } from './config';
import { createDb } from './db';
import { resetPassword } from './reset-password';
import { createSetupLink } from './setup/links';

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
} else {
  console.log('Usage: yana setup-link               Print a new private link for creating the admin account.');
  console.log('       yana reset-password <email>   Give a person a new password and sign them out everywhere.');
  process.exitCode = command ? 1 : 0;
}
