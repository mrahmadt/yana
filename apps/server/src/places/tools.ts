import {
  PLACE_ADDRESS_MAX,
  PLACE_NAME_MAX,
  PLACE_RADIUS_MAX,
  PLACE_RADIUS_MIN,
  type Place,
  type PlaceFound,
} from '@app/contracts';
import { HttpException } from '@nestjs/common';
import { z } from 'zod';
import { savedOnce } from '../chat/durable';
import type { RunTool, ToolOutcome } from '../chat/tools';
import type { PlacesService } from './places.service';

const name = z.string().trim().min(1).max(PLACE_NAME_MAX);
const where = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .optional()
  .describe('The address, a Google Maps link or "lat, lng", exactly as the person gave it.');
const radius = z
  .number()
  .int()
  .min(PLACE_RADIUS_MIN)
  .max(PLACE_RADIUS_MAX)
  .optional()
  .describe(`Meters, ${PLACE_RADIUS_MIN} if not asked.`);
const point = {
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  address: z
    .string()
    .trim()
    .max(PLACE_ADDRESS_MAX)
    .optional()
    .describe('With lat and lng from a match: that match’s address.'),
};

const SaveInput = z.object({ name, where, ...point, radiusM: radius });
const UpdateInput = z.object({
  name: name.describe('The place’s current name.'),
  newName: name.optional(),
  where,
  ...point,
  radiusM: radius,
});
const DeleteInput = z.object({ name });
const OfferInput = z.object({ name: name.describe('The name to save it with, as the person calls it.') });

const failed = (model: string, page: string): ToolOutcome => ({
  output: { error: model },
  status: 'failed',
  summary: page,
});
const view = (place: Place) => ({
  name: place.name,
  address: place.address,
  lat: place.lat,
  lng: place.lng,
  radiusM: place.radiusM,
  mapsUrl: place.mapsUrl,
});
// What the place's line shows: the lookup's address or the words the person gave, never a link.
const addressOf = (found: PlaceFound, where?: string) => {
  const text = found.address ?? where ?? null;
  return text && !/^https?:\/\//i.test(text) ? text.slice(0, PLACE_ADDRESS_MAX) : null;
};
// A point, for a choice between matches. The line of a saved place has only its name: a later reply that needs the point
// reads it with places_list.
const at = (point: { lat: number; lng: number }) => `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`;
const errorText = (error: unknown) =>
  error instanceof HttpException ? error.message : 'Something went wrong, so nothing changed.';

// Where a save or a move goes: the person's coordinates, or the lookup of what they gave. Several matches: none chosen.
async function pointOf(
  places: PlacesService,
  input: { where?: string; lat?: number; lng?: number; address?: string },
): Promise<{ found: PlaceFound } | { outcome: ToolOutcome } | null> {
  if ((input.lat === undefined) !== (input.lng === undefined))
    return { outcome: failed('Give both lat and lng, or where. Nothing changed.', 'Couldn’t use that place.') };
  if (input.lat !== undefined && input.lng !== undefined)
    return { found: { lat: input.lat, lng: input.lng, address: input.address ?? null } };
  if (!input.where) return null;
  let found: PlaceFound[];
  try {
    found = (await places.lookup(input.where)).found;
  } catch (error) {
    return { outcome: failed(`${errorText(error)} Nothing was saved.`, 'Couldn’t find that place.') };
  }
  if (found.length === 0)
    return {
      outcome: failed(
        'No match for that address, so nothing was saved. Ask for a fuller address, a Google Maps link or coordinates.',
        'Couldn’t find that place.',
      ),
    };
  const [first, ...rest] = found;
  if (first && rest.length === 0) return { found: first };
  if (first)
    return {
      outcome: {
        output: {
          saved: false,
          matches: found.map((one) => ({ address: one.address, lat: one.lat, lng: one.lng })),
          next: 'Several matches. Ask the person which one, then call again with its lat, lng and address.',
        },
        status: 'done',
        summary: `Found ${found.length} matches, none saved: ${found
          .map((one, index) => `${index + 1}. ${one.address ?? 'no address'} (${at(one)})`)
          .join(' · ')}`,
      },
    };
  return null;
}

// The person's saved places, for every assistant of theirs in every space.
// `restriction`: why a change may not be made now (after reading outside material), or null. `replyId`: the reply
// whose tools these are.
export function placesTools(
  places: PlacesService,
  userId: string,
  restriction: (asked?: boolean) => string | null,
  replyId?: string,
): Record<string, RunTool> {
  const asked = new Set<string>();
  const refused = (callId?: string) => {
    const reason = restriction(callId !== undefined && asked.has(callId));
    return reason ? failed(reason, 'Couldn’t change places.') : null;
  };
  return {
    places_list: {
      description:
        'List the person’s saved places (Home, Work, Gym…) with their points and Google Maps links. Use it before naming, changing or linking a saved place. When the person mentions the same address or place again, offer to save it.',
      input: z.object({}),
      pending: 'Checking saved places…',
      run: async () => {
        const all = await places.list(userId);
        return {
          output: { places: all.map(view) },
          status: 'done',
          // Later replies see only this line of the call, so it names the places.
          summary: all.length ? `Saved places: ${all.map((place) => place.name).join(' · ')}` : 'No saved places',
        };
      },
    },
    place_save: {
      description:
        'Save a place the person asks to save, with a short name. Give where (their address, Google Maps link or coordinates, as written) or lat and lng that they or a lookup gave. Never guess coordinates.',
      input: SaveInput,
      pending: 'Saving the place…',
      // After outside material was read, the person sees the place first.
      approval: (raw, call) => {
        asked.delete(call?.id ?? '');
        const { data } = SaveInput.safeParse(raw);
        if (!data || !call?.id || restriction(true)) return null;
        const point = data.lat !== undefined && data.lng !== undefined ? at({ lat: data.lat, lng: data.lng }) : null;
        // A link does not say on the card where it goes: it stays refused.
        if (call.outside && !point && (!data.where || /^https?:/i.test(data.where))) return null;
        asked.add(call.id);
        if (!call.outside) return null;
        const detail = [
          point ?? data.where,
          point && data.address && `Described as: ${data.address}`,
          `${data.radiusM ?? PLACE_RADIUS_MIN} m around it`,
        ];
        return {
          action: `save the place “${data.name}”`,
          detail: detail.filter(Boolean).join('\n'),
          onceOnly: true,
          saves: true,
        };
      },
      run: async (raw, { callId }) => {
        const input = SaveInput.parse(raw);
        const no = refused(callId);
        if (no) return no;
        const at = await pointOf(places, input);
        if (!at) return failed('Give where, or lat and lng, to save a place.', 'Couldn’t save the place.');
        if ('outcome' in at) return at.outcome;
        try {
          const saved = await places.create(userId, {
            name: input.name,
            lat: at.found.lat,
            lng: at.found.lng,
            radiusM: input.radiusM ?? PLACE_RADIUS_MIN,
            address: addressOf(at.found, input.where),
          });
          return { output: { saved: view(saved) }, status: 'done', summary: `Saved place: ${saved.name}` };
        } catch (error) {
          return failed(errorText(error), 'Couldn’t save the place.');
        }
      },
    },
    place_offer: {
      description:
        'Show the person a card to add a place that their request needs (such as Home) and that is not saved, when they did not say where it is. They search the address or use their current location there. Your reply waits for them: once they add it, you get the saved place and go on with their request in this reply. Do not ask for the address in words too.',
      input: OfferInput,
      pending: 'Offering to add the place…',
      beforeApproval: async (raw, callId) => {
        const { data } = OfferInput.safeParse(raw);
        if (!data) return null;
        // Saved once: a recovered reply goes the same way, also when the place was added meanwhile.
        const taken = await savedOnce(`place:${callId}`, async () => Boolean(await places.named(userId, data.name)));
        return taken ? failed(`“${data.name}” is saved already.`, 'That place is saved already.') : null;
      },
      // The person adds it on the card, so the card is always shown.
      approval: (raw) => {
        const { data } = OfferInput.safeParse(raw);
        return data ? { action: `add the place “${data.name}”`, placeAsk: { name: data.name } } : null;
      },
      run: async (raw, { callId }) => {
        const input = OfferInput.parse(raw);
        // The place of that name, which was not there when the card opened; else the one added since, which the person
        // may have named in another way.
        const added =
          (await places.named(userId, input.name)) ||
          (replyId && callId ? await places.addedOn(userId, replyId, callId) : null);
        if (!added)
          return failed(
            'The person added no place. Do not offer it again in this reply: do the other work, and say what is still needed.',
            'No place was added',
          );
        return {
          output: { added: view(added), note: 'The person added this place. Go on with their request.' },
          status: 'done',
          summary: `Added the place “${added.name}”`,
        };
      },
    },
    place_update: {
      description: 'Rename a saved place, move it (where, or lat and lng) or change its radius, by its current name.',
      input: UpdateInput,
      pending: 'Changing the place…',
      run: async (raw) => {
        const input = UpdateInput.parse(raw);
        const no = refused();
        if (no) return no;
        const place = await places.named(userId, input.name);
        if (!place)
          return failed(`No saved place is named “${input.name}”. Use places_list.`, 'Couldn’t find that place.');
        const at = await pointOf(places, input);
        if (at && 'outcome' in at) return at.outcome;
        try {
          const saved = await places.update(userId, place.id, {
            ...(input.newName && { name: input.newName }),
            ...(at && { lat: at.found.lat, lng: at.found.lng, address: addressOf(at.found, input.where) }),
            ...(input.radiusM && { radiusM: input.radiusM }),
          });
          return { output: { saved: view(saved) }, status: 'done', summary: `Changed place: ${saved.name}` };
        } catch (error) {
          return failed(errorText(error), 'Couldn’t change the place.');
        }
      },
    },
    place_delete: {
      description: 'Delete a saved place by its name, when the person asks. They confirm on a card first.',
      input: DeleteInput,
      pending: 'Deleting the place…',
      approval: (raw) => {
        const parsed = DeleteInput.safeParse(raw);
        return parsed.success ? { action: `delete your saved place “${parsed.data.name}”` } : null;
      },
      run: async (raw) => {
        const input = DeleteInput.parse(raw);
        const place = await places.named(userId, input.name);
        if (!place)
          return failed(`No saved place is named “${input.name}”. Use places_list.`, 'Couldn’t find that place.');
        await places.remove(userId, place.id);
        return { output: { deleted: place.name }, status: 'done', summary: `Deleted place: ${place.name}` };
      },
    },
  };
}
