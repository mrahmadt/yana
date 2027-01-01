import { type AiDefaults, FEATURE_TIPS, type FeatureTip } from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, count, eq, gt, ne, sql } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import type { Db } from '../db';
import {
  assistants,
  groups,
  managedPlugins,
  phones,
  places,
  plugins,
  routines,
  spaces,
  user,
  vaultItems,
} from '../db/schema';
import type { SessionUser } from '../guards';
import { SettingsStore } from '../settings/settings-store';
import { DB } from '../tokens';

// With so many assistants in one space, a second space helps to keep them apart.
const MANY_ASSISTANTS = 3;

// `inPhoneApp`: they ask from the phone app, which Yana may not know yet right after they signed in.
export type Person = Pick<SessionUser, 'id' | 'role'> & { inPhoneApp?: boolean };
type Owned =
  | typeof assistants
  | typeof groups
  | typeof managedPlugins
  | typeof phones
  | typeof places
  | typeof plugins
  | typeof routines
  | typeof spaces
  | typeof vaultItems;

// Which features a person could use and does not.
@Injectable()
export class FeatureTips {
  // Each says whether its feature is unused. Those of `admin` are about the server's settings.
  private readonly admin: Partial<Record<FeatureTip, () => Promise<boolean>>> = {
    backups: async () => !((await this.settings.get()).backups as { on?: boolean } | null)?.on,
    search: async () => !(await this.settings.get()).search,
    analytics: async () => !((await this.settings.get()).analytics as { on?: boolean } | null)?.on,
    voice: async () => !(await this.ai.dictationName()),
    // One that the admin turned off is not missed.
    pictures: async () => {
      const { pictures, videos } = (await this.settings.get()).aiDefaults as Partial<AiDefaults>;
      return (
        (pictures?.kind !== 'off' && !(await this.ai.pictureModel())) ||
        (videos?.kind !== 'off' && !(await this.ai.videoModel()))
      );
    },
    remote: async () => (((await this.settings.get()).remote as { mode?: string } | null)?.mode ?? 'local') === 'local',
  };
  private readonly everyone: Partial<Record<FeatureTip, (userId: string) => Promise<boolean>>> = {
    phone: async (id) => !(await this.has(phones, id)),
    // A phone in use, and none that notifications can reach.
    notifications: async (id) => {
      const used = await this.db
        .select({ token: phones.relayToken })
        .from(phones)
        .where(and(eq(phones.userId, id), gt(phones.seenAt, sql`now() - interval '60 days'`)));
      return used.length > 0 && used.every(({ token }) => !token);
    },
    routines: async (id) => (await this.has(assistants, id)) && !(await this.has(routines, id)),
    plugins: async (id) =>
      (await this.has(assistants, id)) && !(await this.has(plugins, id)) && !(await this.has(managedPlugins, id)),
    assistants: async (id) => (await this.assistantsInSpaces(id)).reduce((sum, n) => sum + n, 0) === 1,
    twoStep: async (id) => {
      const [own] = await this.db.select({ on: user.twoFactorEnabled }).from(user).where(eq(user.id, id));
      return !own?.on;
    },
    aboutYou: async (id) => {
      const [own] = await this.db.select({ text: user.aboutYou }).from(user).where(eq(user.id, id));
      const [space] = await this.db
        .select({ id: spaces.id })
        .from(spaces)
        .where(and(eq(spaces.userId, id), ne(spaces.aboutYou, '')))
        .limit(1);
      return !own?.text && !space;
    },
    spaces: async (id) => {
      const each = await this.assistantsInSpaces(id);
      return each.length === 1 && (each[0] ?? 0) >= MANY_ASSISTANTS;
    },
    groups: async (id) =>
      (await this.assistantsInSpaces(id)).some((assistants) => assistants >= 2) && !(await this.has(groups, id)),
    vault: async (id) => (await this.has(spaces, id)) && !(await this.has(vaultItems, id)),
    places: async (id) => !(await this.has(places, id)),
  };

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(AiService) private readonly ai: AiService,
  ) {}

  // Whether the tip is for this person and about something they do not use.
  async helps(tip: FeatureTip, { id, role, inPhoneApp }: Person): Promise<boolean> {
    if (tip === 'phone' && inPhoneApp) return false;
    const everyone = this.everyone[tip];
    if (everyone) return everyone(id);
    return role === 'admin' && ((await this.admin[tip]?.()) ?? false);
  }

  // The first tip that helps this person, without those in `seen`.
  async next(person: Person, seen: ReadonlySet<string>): Promise<FeatureTip | null> {
    for (const tip of FEATURE_TIPS) if (!seen.has(tip) && (await this.helps(tip, person))) return tip;
    return null;
  }

  private async has(table: Owned, userId: string): Promise<boolean> {
    const rows = await this.db.select({ id: table.id }).from(table).where(eq(table.userId, userId)).limit(1);
    return rows.length > 0;
  }

  // How many assistants each of the person's spaces has.
  private async assistantsInSpaces(userId: string): Promise<number[]> {
    const rows = await this.db
      .select({ n: count(assistants.id) })
      .from(spaces)
      .leftJoin(assistants, eq(assistants.spaceId, spaces.id))
      .where(eq(spaces.userId, userId))
      .groupBy(spaces.id);
    return rows.map(({ n }) => n);
  }
}
