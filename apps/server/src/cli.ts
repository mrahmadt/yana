import { loadConfig } from './config';
import { createDb } from './db';
import { createSetupLink } from './setup/links';

// Commands for the person who runs the server: `docker compose exec server yana <command>`.
const [command] = process.argv.slice(2);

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
} else {
  console.log('Usage: yana setup-link   Print a new private link for creating the admin account.');
  process.exitCode = command ? 1 : 0;
}
