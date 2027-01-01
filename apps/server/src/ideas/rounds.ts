import { IDEA_DAYS, IDEAS_MAX } from '@app/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, inArray, isNotNull } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import { outputShare, rawTokens, roomOf } from '../chat/size';
import type { Db } from '../db';
import { assistants, ideaRounds, ideas } from '../db/schema';
import { DB } from '../tokens';
import { IdeasService } from './ideas.service';
import { checkIdeas, hasMatter, IDEAS_SYSTEM, type IdeaInput, ideasPrompt } from './input';
import { IdeaSources, KINDS } from './sources';

const DAY_MS = 24 * 60 * 60 * 1000;
// How long a round's one call may take. What it may write is the share of the model's window that any call has.
const TIMEOUT_MS = 5 * 60_000;

export type RoundOutcome = 'ideas' | 'none' | 'failed';

// A round: the ideas of one person in one space, from one model call. When a round is due is decided apart.
@Injectable()
export class IdeaRounds {
  private readonly logger = new Logger('Ideas');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(IdeasService) private readonly service: IdeasService,
    @Inject(IdeaSources) private readonly sources: IdeaSources,
    @Inject(AiService) private readonly ai: AiService,
  ) {}

  // Makes the round and says how it ended. Null: no round was made, because ideas are off, their model is not offered,
  // the page is full, or the space has no assistant.
  async run(userId: string, spaceId: string): Promise<RoundOutcome | null> {
    if ((await this.service.server()).off) return null;
    const own = await this.service.settingsOf(userId);
    const ref = own.every === 'off' ? null : await this.service.model(own);
    if (!ref) return null;
    await this.sources.sweep(userId, spaceId);
    const free = IDEAS_MAX - (await this.onPage(userId, spaceId));
    if (free <= 0) return null;
    // The whole request must fit the model's window: for a small one, every source gives less.
    const { window, maxOutput } = await this.ai.windowOf(ref);
    const room = roomOf(window, maxOutput);
    const multiplier = await this.ai.multiplierOn(ref);
    const size = (text: string) => Math.ceil(rawTokens(text) * multiplier);
    const whole = (input: IdeaInput) => size(IDEAS_SYSTEM + ideasPrompt(input));
    const fixed = size(IDEAS_SYSTEM) + 500;
    let read = await this.sources.read(userId, spaceId, own);
    for (let share = 1, tries = 0; read && whole(read.input) > room && tries < 12; tries += 1) {
      const before = whole(read.input);
      share *= Math.max(0, (room - fixed) / (before - fixed)) * 0.9;
      read = await this.sources.read(userId, spaceId, own, share);
      // A share that is still above what was collected changes nothing: go down faster.
      if (read && whole(read.input) >= before) share /= 2;
    }
    if (!read) return null;
    if (whole(read.input) > room) {
      this.logger.warn('A round of ideas failed: the model’s window is too small for the request.');
      return this.save(userId, spaceId, 'failed', read.newest, []);
    }
    const { input, newest } = read;
    // Nothing of the person to work from: no call is paid for.
    if (!hasMatter(input)) return this.save(userId, spaceId, 'none', newest, []);
    let answer: string;
    try {
      const reply = await this.ai.generate(
        ref,
        {
          system: IDEAS_SYSTEM,
          prompt: ideasPrompt(input),
          maxOutputTokens: outputShare(window, maxOutput),
          timeoutMs: TIMEOUT_MS,
          once: true,
        },
        { kind: 'ideas', userId, spaceId },
      );
      answer = reply.text;
    } catch (error) {
      this.logger.warn(`A round of ideas failed: ${error instanceof Error ? error.message : String(error)}`);
      return this.save(userId, spaceId, 'failed', newest, []);
    }
    const { ideas: found, dropped } = checkIdeas(answer, input, free);
    // Why ideas were left out, without their words.
    if (dropped.length) this.logger.log(`Ideas left out: ${dropped.map((idea) => idea.why).join('; ')}`);
    if (dropped.some((idea) => idea.why === 'not JSON')) return this.save(userId, spaceId, 'failed', newest, []);
    return this.save(userId, spaceId, found.length ? 'ideas' : 'none', newest, found);
  }

  // How many ideas wait on the person's page in the space.
  private async onPage(userId: string, spaceId: string): Promise<number> {
    return this.db.$count(
      ideas,
      and(
        eq(ideas.userId, userId),
        eq(ideas.spaceId, spaceId),
        inArray(ideas.state, ['new', 'seen']),
        isNotNull(ideas.assistantId),
        gt(ideas.createdAt, new Date(Date.now() - IDEA_DAYS * DAY_MS)),
      ),
    );
  }

  // Saves the round's ideas and how it ended. The model took its time: what the person turned off or deleted meanwhile
  // is left out.
  private async save(
    userId: string,
    spaceId: string,
    outcome: RoundOutcome,
    messageSeq: number,
    found: ReturnType<typeof checkIdeas>['ideas'],
  ): Promise<RoundOutcome> {
    const now = new Date();
    return this.db.transaction(async (tx) => {
      const off = new Set((await this.service.settingsOf(userId)).sourcesOff.flatMap((source) => KINDS[source]));
      const team = found.length
        ? await tx
            .select({ id: assistants.id })
            .from(assistants)
            .where(
              inArray(
                assistants.id,
                found.map((idea) => idea.assistantId),
              ),
            )
        : [];
      const kept = found.filter(
        (idea) =>
          team.some((assistant) => assistant.id === idea.assistantId) && !idea.sources.some((ref) => off.has(ref.kind)),
      );
      const ended: RoundOutcome = outcome === 'ideas' && !kept.length ? 'none' : outcome;
      if (kept.length)
        await tx.insert(ideas).values(kept.map((idea, rank) => ({ ...idea, userId, spaceId, rank, createdAt: now })));
      await tx
        .insert(ideaRounds)
        .values({ userId, spaceId, ranAt: now, outcome: ended, messageSeq })
        .onConflictDoUpdate({
          target: [ideaRounds.userId, ideaRounds.spaceId],
          set: { ranAt: now, outcome: ended, messageSeq },
        });
      return ended;
    });
  }
}
