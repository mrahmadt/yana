import {
  mapsUrlOf,
  PLACES_MAX,
  type Place,
  type PlaceInput,
  type PlaceLookup,
  type PlacesSettingsView,
  type PlaceUpdate,
} from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, getTableColumns, gte, sql } from 'drizzle-orm';
import { ChatEvents } from '../chat/events';
import type { Db } from '../db';
import { approvals, places, routines } from '../db/schema';
import { BadRequestException, ConflictException, NotFoundException } from '../errors';
import { kindOf } from '../quiet-errors';
import { SettingsStore } from '../settings/settings-store';
import { DB } from '../tokens';
import { LookupError, lookUp, type Send } from './lookup';

const GOOGLE_KEY = 'places.google_key';
type Row = typeof places.$inferSelect;

export const placeView = (row: Row): Place => ({
  id: row.id,
  name: row.name,
  lat: row.lat,
  lng: row.lng,
  radiusM: row.radiusM,
  address: row.address,
  mapsUrl: mapsUrlOf(row.lat, row.lng),
});

const taken = (name: string) => new ConflictException('places.nameTaken', { name });
const isTaken = (error: unknown) => kindOf(error) === '23505';

// A person's saved places, and the server's address lookup.
@Injectable()
export class PlacesService {
  // For tests: the requests that the lookup sends.
  send?: Send;
  osmGapMs?: number;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(ChatEvents) private readonly events: ChatEvents,
  ) {}

  async list(userId: string): Promise<Place[]> {
    const rows = await this.db.select().from(places).where(eq(places.userId, userId)).orderBy(asc(places.name));
    return rows.map(placeView);
  }

  // The place with this name, whatever its case.
  async named(userId: string, name: string): Promise<Place | null> {
    const [row] = await this.db
      .select()
      .from(places)
      .where(and(eq(places.userId, userId), sql`lower(${places.name}) = lower(${name.trim()})`));
    return row ? placeView(row) : null;
  }

  // The place that the person added since the card of a reply's call asked for one: the newest.
  async addedOn(userId: string, replyId: string, callId: string): Promise<Place | null> {
    const [row] = await this.db
      .select(getTableColumns(places))
      .from(places)
      .innerJoin(
        approvals,
        and(
          eq(approvals.messageId, replyId),
          eq(approvals.callId, callId),
          eq(approvals.tool, 'place_offer'),
          eq(approvals.state, 'allowed'),
        ),
      )
      .where(and(eq(places.userId, userId), gte(places.createdAt, approvals.createdAt)))
      .orderBy(desc(places.createdAt))
      .limit(1);
    return row ? placeView(row) : null;
  }

  async create(userId: string, input: PlaceInput): Promise<Place> {
    const [row] = await this.db.select({ n: count() }).from(places).where(eq(places.userId, userId));
    if ((row?.n ?? 0) >= PLACES_MAX) throw new BadRequestException('places.full', { count: PLACES_MAX });
    try {
      const [saved] = await this.db
        .insert(places)
        .values({ userId, ...input })
        .returning();
      if (!saved) throw new Error('The place was not saved');
      this.events.publish(userId, { type: 'places' });
      return placeView(saved);
    } catch (error) {
      if (isTaken(error)) throw taken(input.name);
      throw error;
    }
  }

  async update(userId: string, id: string, change: PlaceUpdate): Promise<Place> {
    try {
      const [saved] = await this.db
        .update(places)
        .set({ ...change, updatedAt: new Date() })
        .where(and(eq(places.id, id), eq(places.userId, userId)))
        .returning();
      if (!saved) throw new NotFoundException('places.gone');
      this.events.publish(userId, { type: 'places' });
      return placeView(saved);
    } catch (error) {
      if (isTaken(error)) throw taken(change.name ?? '');
      throw error;
    }
  }

  // Its arrive and leave routines are paused and left without a place, so that the person chooses a new one.
  async remove(userId: string, id: string): Promise<Place> {
    const gone = await this.db.transaction(async (tx) => {
      await tx
        .update(routines)
        .set({ enabled: false, autoPaused: true, causes: ['place_deleted'] })
        .where(and(eq(routines.placeId, id), eq(routines.userId, userId), eq(routines.done, false)));
      const [removed] = await tx
        .delete(places)
        .where(and(eq(places.id, id), eq(places.userId, userId)))
        .returning();
      if (!removed) throw new NotFoundException('places.gone');
      return placeView(removed);
    });
    this.events.publish(userId, { type: 'places' });
    return gone;
  }

  async lookup(text: string): Promise<PlaceLookup> {
    try {
      return await lookUp(text, {
        googleKey: await this.settings.secret(GOOGLE_KEY),
        ...(this.send && { send: this.send }),
        ...(this.osmGapMs !== undefined && { osmGapMs: this.osmGapMs }),
      });
    } catch (error) {
      if (error instanceof LookupError) throw new BadRequestException(error.said);
      throw error;
    }
  }

  async settingsView(): Promise<PlacesSettingsView> {
    return { googleKeySaved: (await this.settings.secret(GOOGLE_KEY)) !== null };
  }

  async saveGoogleKey(key: string | null): Promise<void> {
    await this.settings.setSecret(GOOGLE_KEY, key);
  }
}
