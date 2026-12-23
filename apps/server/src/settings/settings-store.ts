import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';
import { serverSecrets, serverSettings } from '../db/schema';
import type { SecretBox } from '../secret-box';
import { DB, SECRET_BOX } from '../tokens';

export type SettingsRow = typeof serverSettings.$inferSelect;
// The name of the sealed GitHub key that plugins are read with.
export const GITHUB_KEY = 'plugins.github';
type SettingsUpdate = Partial<Omit<typeof serverSettings.$inferInsert, 'id'>>;

// The server's settings row and its sealed secrets.
@Injectable()
export class SettingsStore {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
  ) {}

  // Makes the row on first start, with the name from the installer.
  async ensure(name: string): Promise<void> {
    await this.db.insert(serverSettings).values({ id: 1, name }).onConflictDoNothing();
  }

  async get(): Promise<SettingsRow> {
    const [row] = await this.db.select().from(serverSettings).where(eq(serverSettings.id, 1));
    if (!row) throw new Error('The server settings are missing');
    return row;
  }

  async update(values: SettingsUpdate): Promise<void> {
    await this.db.update(serverSettings).set(values).where(eq(serverSettings.id, 1));
  }

  async secret(name: string): Promise<string | null> {
    const [row] = await this.db.select().from(serverSecrets).where(eq(serverSecrets.name, name));
    return row ? this.box.open(row.sealed) : null;
  }

  // Saves a secret that is made once, and gives the one that is kept: an earlier one is never replaced.
  async addSecret(name: string, value: string): Promise<string> {
    await this.db
      .insert(serverSecrets)
      .values({ name, sealed: this.box.seal(value) })
      .onConflictDoNothing();
    const kept = await this.secret(name);
    if (kept === null) throw new Error('The secret was not saved');
    return kept;
  }

  async setSecret(name: string, value: string | null): Promise<void> {
    if (value === null) {
      await this.db.delete(serverSecrets).where(eq(serverSecrets.name, name));
      return;
    }
    const sealed = this.box.seal(value);
    await this.db
      .insert(serverSecrets)
      .values({ name, sealed })
      .onConflictDoUpdate({ target: serverSecrets.name, set: { sealed } });
  }
}
