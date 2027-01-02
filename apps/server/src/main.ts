import { createApp } from './app';
import { loadConfig } from './config';
import { createDb, migrateDb } from './db';
import { PluginCatalogService } from './plugins/catalog';
import { REFRESH_SIGNAL } from './plugins/refresh-catalog';
import { createSetupLink } from './setup/links';

const config = (() => {
  try {
    return loadConfig();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
})();

const { db } = createDb(config.DATABASE_URL);
await migrateDb(db);
const app = await createApp(config, db);
await app.listen({ port: config.PORT, host: '0.0.0.0' });

// `yana refresh-plugins` (cli.ts).
process.on(REFRESH_SIGNAL, () => {
  const catalog = app.get(PluginCatalogService);
  if (!catalog.isOff()) void catalog.refresh();
});

const link = await createSetupLink(db, config.PUBLIC_URL);
if (link) {
  console.log(
    `\nYana is ready. Open this private link to set it up (it works once, within three days):\n\n  ${link}\n`,
  );
} else {
  console.log(`\nYana is ready at ${config.PUBLIC_URL}\n`);
}
