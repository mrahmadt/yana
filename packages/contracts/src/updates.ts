// Updates of Yana: Settings, This server, Updates.

export type NewVersion = {
  version: string;
  publishedAt: string;
  // The release notes, in Markdown.
  notes: string;
  // Its computers' image is another one: the computers of this server are made again.
  computers: boolean;
  // Its firewall rules are others, and this server uses them: the update needs sudo on the server machine.
  rules: boolean;
};

export type UpdatesView = {
  // The installed one.
  version: string;
  // Built from its source: updated with git, not with ./install.sh update.
  source: boolean;
  // UPDATE_CHECK=off in .env: nothing is checked.
  off: boolean;
  // The last check that worked.
  checkedAt: string | null;
  // The last check did not work.
  failed: boolean;
  // Null when the installed version is the newest one known.
  newer: NewVersion | null;
  // Until when the mark in the menus is hidden.
  remindAt: string | null;
};

export type UpdatesAttention = { attention: boolean };
