import { randomUUID } from 'node:crypto';
import { LOCATION_ASK_MINUTES, type Location, type LocationAsk, mapsUrlOf } from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ChatEvents } from '../chat/events';
import type { RunTool, ToolOutcome } from '../chat/tools';
import { NotFoundException } from '../errors';
import { PhonesService } from '../phones/phones.service';

type Answer = Location | 'refused' | 'no-answer';
type Waiting = LocationAsk & { done: (answer: Answer) => void };

// Assistants' questions where the person is. The person answers each one on their phone, and the answer goes to that
// one call only. In memory, as nothing of it is to be kept.
@Injectable()
export class LocationAsks {
  private readonly asks = new Map<string, Waiting>();

  constructor(
    @Inject(ChatEvents) private readonly events: ChatEvents,
    @Inject(PhonesService) private readonly phones: PhonesService,
  ) {}

  waiting(userId: string): LocationAsk | null {
    const ask = this.asks.get(userId);
    return ask ? { id: ask.id, name: ask.name } : null;
  }

  // A newer question takes the place of one that waits.
  ask(userId: string, { id: assistantId, name }: { id: string; name: string }, signal: AbortSignal): Promise<Answer> {
    this.asks.get(userId)?.done('no-answer');
    return new Promise((resolve) => {
      const id = randomUUID();
      const done = (answer: Answer) => {
        if (this.asks.get(userId)?.id !== id) return;
        clearTimeout(timer);
        signal.removeEventListener('abort', stopped);
        this.asks.delete(userId);
        this.events.publish(userId, { type: 'location' });
        resolve(answer);
      };
      const stopped = () => done('no-answer');
      const timer = setTimeout(stopped, LOCATION_ASK_MINUTES * 60_000);
      this.asks.set(userId, { id, name, done });
      signal.addEventListener('abort', stopped);
      if (signal.aborted) return stopped();
      this.events.publish(userId, { type: 'location' });
      void this.phones.askLocation(userId, assistantId, id).catch(() => {});
    });
  }

  answer(userId: string, id: string, location: Location | null): void {
    const ask = this.asks.get(userId);
    if (ask?.id !== id) throw new NotFoundException('places.questionEnded');
    ask.done(location ?? 'refused');
  }
}

const failed = (error: string, summary: string): ToolOutcome => ({ status: 'failed', output: { error }, summary });

export function locationTool(
  asks: LocationAsks,
  phones: PhonesService,
  person: { userId: string; assistant: { id: string; name: string } },
): RunTool {
  return {
    description:
      'Where the person is right now, for a request that needs it, such as what is near them. Their phone asks them to share it once. Use it only when they ask for something about where they are.',
    input: z.object({}),
    pending: 'Asking your phone for your location…',
    run: async (_input, { signal }) => {
      if (!(await phones.has(person.userId)))
        return failed(
          'The person does not use the Yana app on a phone. Ask where they are, or use a saved place.',
          'No phone to ask for your location.',
        );
      const answer = await asks.ask(person.userId, person.assistant, signal);
      signal.throwIfAborted();
      if (answer === 'refused')
        return failed('The person chose not to share it. Do not ask again for this request.', 'Location not shared.');
      if (answer === 'no-answer')
        return failed(
          'No answer from the phone in time. Offer to use a saved place, or ask where they are.',
          'Your phone did not answer in time.',
        );
      // Six decimals are 11 cm: the phone's own have rounding noise after them.
      const round = (degrees: number) => Number(degrees.toFixed(6));
      const here = { ...answer, lat: round(answer.lat), lng: round(answer.lng) };
      return {
        status: 'done',
        output: {
          ...here,
          mapsUrl: mapsUrlOf(here.lat, here.lng),
          // The reply stays in the chat.
          note: 'The person was told that this is not kept in the chat. In your answer name the area or what is near; do not write the coordinates, or a link that contains them, unless they ask for them.',
        },
        // The place itself is not kept in the chat.
        summary: 'You shared your location once. It is not kept in the chat.',
      };
    },
  };
}
