// Settings, This server, About.
export type AboutView = {
  name: string;
  // The address people open.
  address: string;
  version: string;
  // When the installed version was published; null when this server does not know it.
  publishedAt: string | null;
  // The new version that is ready.
  newer: string | null;
  // The last check worked and found nothing newer.
  upToDate: boolean;
  // When the first account was made, which is how an installation ends.
  installedAt: string | null;
  // Where the server runs, such as Linux and ARM64.
  system: { os: string; processor: string };
  // Such as "PostgreSQL 18.1".
  database: string;
};
