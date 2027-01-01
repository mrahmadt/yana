import { randomUUID } from 'node:crypto';
import { AiError } from '@app/ai';
import { IDEA_DAYS, IDEAS_MAX, IDEAS_RANGE_DAYS, type IdeasNow } from '@app/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, inArray, isNotNull, sql } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import { outputShare, rawTokens, roomOf } from '../chat/size';
import type { Db } from '../db';
import { assistants, ideaRounds, ideas } from '../db/schema';
import { PhonesService } from '../phones/phones.service';
import { noteError } from '../quiet-errors';
import { DB } from '../tokens';
import { IdeasService, RUNNING_MS } from './ideas.service';
import { checkIdeas, hasMatter, type IdeaInput, ideasPrompt, ideasSystem } from './input';
import { IdeaReading, type Offered, type Reading } from './reading';
import { IdeaSources, KINDS } from './sources';

const DAY_MS = 24 * 60 * 60 * 1000;
// How long a round's one call may take. What it may write is the share of the model's window that any call has.
const TIMEOUT_MS = 5 * 60_000;
// How long a round that reads by itself may take in all, the most characters of one thing that it reads, and the tokens
// that its instructions for reading and its calls take of the model's window.
const READING_MS = 10 * 60_000;
const READ_CHARS = 12_000;
const READING_FIXED = 2_000;
const LAST_LINE = 'Nothing more can be read. Answer now with the JSON object of the ideas.';

// How often the due rounds are looked for, how many are made in one look (each waits for a model), and how long a
// round that could not be made (ideas off, no model, a full page) waits before it is looked at again.
const SWEEP_MS = 5 * 60_000;
const SWEEP_MAX = 3;
const WAIT_MS = 60 * 60_000;
// A round runs from this hour of the person's day: in the morning, and not before, as it notifies their phone.
const FROM_HOUR = 8;
// The first round comes after the person's first week with this many messages in the space.
const FIRST = { days: 7, messages: 10 };

export type RoundOutcome = 'ideas' | 'none' | 'failed';
const keyOf = (round: { userId: string; spaceId: string }) => `${round.userId} ${round.spaceId}`;
// How the last round ended, as it is kept: a second failure in a row is told apart, so that it is not tried every day.
type Kept = (typeof ideaRounds.$inferSelect)['outcome'];
// The round as it was before it was claimed.
type Earlier = { ranAt: Date | null; outcome: Kept; messageSeq: number };
// `seq`: the person's newest message in the space now.
type Due = Earlier & { userId: string; spaceId: string; seq: number };

// A round: the ideas of one person in one space. The model is called once, or several times when it reads the person's
// plugins and the web by itself first. When a round is due is decided apart.
@Injectable()
export class IdeaRounds {
  private readonly logger = new Logger('Ideas');
  private sweeping = false;
  private swept = 0;
  // The rounds that could not be made, and when that was seen.
  private readonly waiting = new Map<string, number>();
  // The page that a person opened, whose round is the next one made.
  private opened: { userId: string; spaceId: string } | undefined;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(IdeasService) private readonly service: IdeasService,
    @Inject(IdeaSources) private readonly sources: IdeaSources,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(IdeaReading) private readonly reading: IdeaReading,
    @Inject(PhonesService) private readonly phones: PhonesService,
  ) {}

  // Makes the rounds that are due, a few at a time. Each is claimed before its model is called: a server that stops
  // during the call loses that round, and nothing is paid twice.
  // `first`: the person's page that was opened now, whose round is made before the others, also by a look that is
  // going on.
  async sweep(force = false, first?: { userId: string; spaceId: string }): Promise<void> {
    if (first) this.opened = first;
    if (this.sweeping || (!force && Date.now() - this.swept < SWEEP_MS)) return;
    this.sweeping = true;
    this.swept = Date.now();
    try {
      // Read again before each round: the one before took its time.
      for (let made = 0, looks = 0; made < SWEEP_MAX && looks < SWEEP_MAX * 4; looks += 1) {
        const ready = (await this.due()).filter((each) => Date.now() - (this.waiting.get(keyOf(each)) ?? 0) >= WAIT_MS);
        const opened = this.opened;
        this.opened = undefined;
        const due = (opened && ready.find((each) => keyOf(each) === keyOf(opened))) ?? ready[0];
        if (!due) break;
        const claimed = await this.claim(due);
        if (!claimed) continue;
        try {
          // A round that was not made keeps what it had, and is not looked at again for a while. One that broke
          // stays claimed: its model may have been paid.
          if (await this.run(due.userId, due.spaceId, due)) made += 1;
          else {
            this.waiting.set(keyOf(due), Date.now());
            await this.giveBack(due, claimed);
          }
        } catch (error) {
          // Its model may have been called: it counts as one of this look.
          made += 1;
          this.logger.warn(`A round of ideas broke: ${noteError('ai', error)}`);
        }
      }
    } catch (error) {
      // Not again at once for the page that was opened.
      this.opened = undefined;
      this.logger.warn(`The rounds of ideas could not be made: ${noteError('ai', error)}`);
    } finally {
      this.sweeping = false;
    }
    // A page that was opened during the last round of this look.
    if (this.opened) void this.sweep(true);
  }

  // Get ideas now: starts a round of the space, whatever its setting for how often says, and does not wait for it. The
  // round is claimed first, as any round, so that it is not made twice. `full`: the page has no room for an idea;
  // `notReady`: ideas are not made for the space now (they are off, or there is no model).
  async now(userId: string, spaceId: string): Promise<IdeasNow> {
    await this.service.mine(userId, spaceId);
    const state = await this.service.state(userId, spaceId);
    if (state !== 'ready' && state !== 'failed') return { result: 'notReady' };
    await this.sources.sweep(userId, spaceId);
    if ((await this.onPage(userId, spaceId)) >= IDEAS_MAX) return { result: 'full' };
    const mine = and(eq(ideaRounds.userId, userId), eq(ideaRounds.spaceId, spaceId));
    const last = async () => {
      const [row] = await this.db.select().from(ideaRounds).where(mine);
      return row;
    };
    await this.db.insert(ideaRounds).values({ userId, spaceId }).onConflictDoNothing();
    const row = await last();
    const started = (ranAt: Date | null | undefined): IdeasNow => ({
      result: 'started',
      since: (ranAt ?? new Date()).toISOString(),
    });
    if (row?.ranAt && !row.outcome && Date.now() - row.ranAt.getTime() < RUNNING_MS) return started(row.ranAt);
    const due: Due = {
      userId,
      spaceId,
      ranAt: row?.ranAt ?? null,
      outcome: row?.outcome ?? null,
      messageSeq: row?.messageSeq ?? 0,
      seq: await this.sources.newestIn(userId, spaceId, await this.service.settingsOf(spaceId)),
    };
    const claimed = await this.claim(due);
    // Another press, or a look for due rounds, took it meanwhile: that round is the one.
    if (!claimed) return started((await last())?.ranAt);
    void this.run(userId, spaceId, due)
      .then(async (made) => {
        if (!made) await this.giveBack(due, claimed);
      })
      .catch(async (error) => {
        this.logger.warn(`A round of ideas broke: ${noteError('ai', error)}`);
        await this.db
          .update(ideaRounds)
          .set({ outcome: 'failed' })
          .where(and(mine, eq(ideaRounds.ranAt, claimed)))
          .catch(() => {});
      });
    return started(claimed);
  }

  // The rounds that are due, the longest waiting first. A round is due by the person's setting, counted in days of the
  // space's time zone (then the person's, then the server's), from FROM_HOUR of the person's own day on, wherever the
  // space is; a failed one is tried again the next day, once. None without a new message of the person since the last
  // round, and none while the ideas of the last round were never opened.
  private async due(): Promise<Due[]> {
    await this.db.execute(
      sql`insert into idea_rounds (user_id, space_id) select user_id, id from spaces on conflict do nothing`,
    );
    const found = await this.db.execute<{
      user_id: string;
      space_id: string;
      ran_at: Date | null;
      outcome: Kept;
      message_seq: string;
      seq: string;
    }>(sql`
      select due.user_id, due.space_id, due.ran_at, due.outcome, due.message_seq, person.seq from idea_rounds due
      join spaces s on s.id = due.space_id
      join "user" u on u.id = due.user_id
      cross join server_settings st
      cross join lateral (select coalesce(s.ideas->>'every', 'weekly') as every,
        now() at time zone coalesce(s.time_zone, u.time_zone, st.time_zone) as local_now,
        now() at time zone coalesce(u.time_zone, st.time_zone) as person_now,
        due.ran_at at time zone coalesce(s.time_zone, u.time_zone, st.time_zone) as local_ran) own
      cross join lateral (select coalesce(max(m.seq), 0) as seq, count(*) as said, min(m.created_at) as first
        from messages m join chats c on c.id = m.chat_id join assistants a on a.id = c.assistant_id
        where a.space_id = s.id and a.user_id = u.id and m.role = 'user' and m.routine is null
          and m.seq > c.deleted_through
          and not coalesce((s.ideas->'assistantsOff') ? a.id::text, false)) person
      where coalesce((st.ideas->>'off')::boolean, false) = false
        and own.every <> 'off'
        and person.seq > due.message_seq
        and extract(hour from own.person_now) >= ${FROM_HOUR}::int
        and case when due.ran_at is null
          then person.said >= ${FIRST.messages}::int and person.first <= now() - make_interval(days => ${FIRST.days}::int)
          else own.local_now::date >= own.local_ran::date + case
            when due.outcome = 'failed' then 1
            when own.every = 'daily' then 1
            when own.every = 'threeDays' then 3
            else 7 end
          end
        and (due.outcome is distinct from 'ideas' or due.opened_at >= due.ran_at)
      order by due.ran_at nulls first, due.user_id, due.space_id`);
    return found.rows.map((row) => ({
      userId: row.user_id,
      spaceId: row.space_id,
      ranAt: row.ran_at && new Date(row.ran_at),
      outcome: row.outcome,
      messageSeq: Number(row.message_seq),
      seq: Number(row.seq),
    }));
  }

  // Takes the round in one step, so that two looks never make it twice. The time it is claimed at, or null when
  // another look took it. A claimed round has no outcome and holds the person's newest message: should the server stop
  // now, the next round waits for a new message and for nothing else.
  private async claim(due: Due): Promise<Date | null> {
    const [row] = await this.db
      .update(ideaRounds)
      // A time of the server's clock in milliseconds, so that it can be compared again.
      .set({ ranAt: new Date(), outcome: null, messageSeq: due.seq })
      .where(
        and(
          eq(ideaRounds.userId, due.userId),
          eq(ideaRounds.spaceId, due.spaceId),
          due.ranAt ? eq(ideaRounds.ranAt, due.ranAt) : sql`${ideaRounds.ranAt} is null`,
        ),
      )
      .returning({ ranAt: ideaRounds.ranAt });
    return row?.ranAt ?? null;
  }

  // A claimed round that was not made keeps what it had.
  private async giveBack(due: Due, claimed: Date): Promise<void> {
    await this.db
      .update(ideaRounds)
      .set({ ranAt: due.ranAt, outcome: due.outcome, messageSeq: due.messageSeq })
      .where(
        and(eq(ideaRounds.userId, due.userId), eq(ideaRounds.spaceId, due.spaceId), eq(ideaRounds.ranAt, claimed)),
      );
  }

  // Makes the round and says how it ended. Null: no round was made, because ideas are off, their model is not offered,
  // the page is full, or the space has no assistant. `earlier`: the round before this one, when it was claimed.
  async run(userId: string, spaceId: string, earlier?: Earlier): Promise<RoundOutcome | null> {
    if ((await this.service.server()).off) return null;
    const own = await this.service.settingsOf(spaceId);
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
    const plain = ideasSystem(own.range);
    const whole = (input: IdeaInput) => size(plain + ideasPrompt(input));
    const fixed = size(plain) + 500;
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
      return this.save(userId, spaceId, 'failed', read.newest, [], earlier);
    }
    const { input, newest } = read;
    // What the round may read by itself, within what the request leaves of the model's window.
    const began = Date.now();
    const timeout = AbortSignal.timeout(READING_MS);
    const offer: Offered | null = await this.reading
      .offer(
        userId,
        input.assistants.map((assistant) => assistant.id),
        {
          plugins: !own.sourcesOff.includes('plugins'),
          pluginsOff: own.pluginsOff,
          web: !own.sourcesOff.includes('web'),
          calls: own.readingCalls,
          chars: READ_CHARS,
          // Counted as the model's calls are: the request as a message, in JSON. A fifth of what is left stays free
          // for what the model writes between its calls.
          room: Math.floor((room - size(plain) - size(JSON.stringify(ideasPrompt(input))) - READING_FIXED) * 0.8),
          size,
          // An admin who turns ideas off ends the reading too.
          own: async () => {
            const now = await this.service.settingsOf(spaceId);
            return (await this.service.server()).off ? { ...now, every: 'off' } : now;
          },
        },
        timeout,
      )
      .catch((error) => {
        this.logger.warn(`A round of ideas reads nothing by itself: ${noteError('plugins', error)}`);
        return null;
      });
    const reads = offer && Object.keys(offer.tools).length > 0 ? offer : null;
    // Whether the model's server refused the tools, so that the round read nothing by itself.
    let noTools = false;
    // Nothing of the person to work from, in Yana or in a plugin: no call is paid for.
    if (!hasMatter(input) && !reads?.plugins.length) return this.save(userId, spaceId, 'none', newest, [], earlier);
    const meta = { kind: 'ideas' as const, userId, spaceId };
    const maxOutputTokens = outputShare(window, maxOutput);
    let answer = '';
    try {
      if (reads) {
        const system = ideasSystem(own.range, {
          plugins: reads.plugins,
          web: reads.web,
          calls: own.readingCalls,
          since: new Date(Date.parse(input.today) - IDEAS_RANGE_DAYS[own.range] * DAY_MS).toISOString().slice(0, 10),
        });
        const parts = this.ai.streamReply(
          ref,
          {
            system,
            // A model that takes no tools makes the round as it was: from what Yana holds.
            systemWithoutTools: plain,
            onWithoutTools: () => {
              noTools = true;
            },
            messages: [{ role: 'user', content: ideasPrompt(input) }],
            tools: reads.tools,
            maxOutputTokens,
            maxRetries: 0,
            fit: { room, size },
            // The calls that read are the only limit: once nothing more can be read, the model is called one last
            // time, without tools. A call that the model got wrong reads nothing and may be made again.
            lastTurnNow: () => reads.ended(),
            effort: {
              turns: own.readingCalls + 1,
              callsPerTurn: own.readingCalls,
              stuckRepeats: own.readingCalls + 1,
              stuckFailedTurns: own.readingCalls + 1,
              lastLine: LAST_LINE,
              failed: () => false,
            },
          },
          timeout,
          { ...meta, session: randomUUID() },
        );
        // The answer is what the model wrote after the last thing it read.
        try {
          for await (const part of parts) {
            if (part.type === 'text') answer += part.text;
            else if (part.type === 'tool-call') answer = '';
          }
        } catch (error) {
          // The window filled though the count left room, as with a model that writes much between its calls: one
          // last call, from what was read, cut to what fits.
          if (!(error instanceof AiError) || error.code !== 'context') throw error;
          if (timeout.aborted) throw new Error('it took too long');
          // The provider may have named a smaller window than Yana knew.
          const known = Math.min(window, error.limit ?? window);
          const fits = roomOf(known, maxOutput) - size(system);
          // A reading that is cut keeps the addresses it held, so that an idea can still give one.
          const kept = (each: Reading, share: number) => {
            if (share >= 1) return each.text;
            const cut = each.text.slice(0, Math.floor(each.text.length * share));
            const lost = [...each.urls].filter((url) => !cut.includes(url));
            return lost.length ? `${cut}\nAddresses in it: ${lost.join(' ')}` : cut;
          };
          const write = (share: number) =>
            [
              ideasPrompt(input),
              'What was read for this round:',
              ...reads.readings.map((each) => each.head + kept(each, share)),
              LAST_LINE,
            ].join('\n\n');
          // Whole when it fits, else cut by one share until it does.
          let share = 1;
          let prompt = write(share);
          for (let tries = 0; size(prompt) > fits && tries < 8; tries += 1) {
            share *= (fits / size(prompt)) * 0.9;
            prompt = write(share);
          }
          const request = { system, prompt, maxOutputTokens: outputShare(known, maxOutput) };
          // Within the time that the round has left.
          const timeoutMs = Math.min(TIMEOUT_MS, Math.max(1_000, READING_MS - (Date.now() - began)));
          answer = (await this.ai.generate(ref, { ...request, timeoutMs, once: true }, meta)).text;
        }
        if (timeout.aborted) throw new Error('it took too long');
      } else {
        const request = { system: plain, prompt: ideasPrompt(input), maxOutputTokens };
        answer = (await this.ai.generate(ref, { ...request, timeoutMs: TIMEOUT_MS, once: true }, meta)).text;
      }
    } catch (error) {
      this.logger.warn(`A round of ideas failed: ${error instanceof Error ? error.message : String(error)}`);
      return this.save(userId, spaceId, 'failed', newest, [], earlier, noTools);
    }
    const { ideas: found, dropped } = checkIdeas(answer, input, free, reads?.readings);
    // Why ideas were left out, without their words.
    if (dropped.length) this.logger.log(`Ideas left out: ${dropped.map((idea) => idea.why).join('; ')}`);
    if (dropped.some((idea) => idea.why === 'not JSON'))
      return this.save(userId, spaceId, 'failed', newest, [], earlier, noTools);
    return this.save(userId, spaceId, found.length ? 'ideas' : 'none', newest, found, earlier, noTools);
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
    earlier?: Earlier,
    // Whether the model took no tools, when it was offered some.
    noTools?: boolean,
  ): Promise<RoundOutcome> {
    const now = new Date();
    const saved = await this.db.transaction(async (tx) => {
      const own = await this.service.settingsOf(spaceId);
      const off = new Set(own.sourcesOff.flatMap((source) => KINDS[source]));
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
      const theirs = await this.sources.ownedBy(
        found.flatMap((idea) => idea.sources),
        own.assistantsOff,
      );
      const kept = found.filter(
        (idea) =>
          team.some((assistant) => assistant.id === idea.assistantId) &&
          !own.assistantsOff.includes(idea.assistantId) &&
          !idea.sources.some(theirs) &&
          !idea.sources.some((ref) => off.has(ref.kind) || (ref.kind === 'plugin' && own.pluginsOff.includes(ref.id))),
      );
      const ended: RoundOutcome = outcome === 'ideas' && !kept.length ? 'none' : outcome;
      if (kept.length)
        await tx.insert(ideas).values(kept.map((idea, rank) => ({ ...idea, userId, spaceId, rank, createdAt: now })));
      // A failed round is tried again the next day without a new message of the person: it keeps the message of the
      // round before. A second failure in a row waits for a new message, as any round does.
      const [last] = earlier
        ? [earlier]
        : await tx
            .select({ outcome: ideaRounds.outcome, messageSeq: ideaRounds.messageSeq })
            .from(ideaRounds)
            .where(and(eq(ideaRounds.userId, userId), eq(ideaRounds.spaceId, spaceId)));
      const again = ended === 'failed' && last?.outcome === 'failed';
      const row = {
        ranAt: now,
        outcome: again ? ('failedAgain' as const) : ended,
        messageSeq: ended === 'failed' && !again ? (last?.messageSeq ?? 0) : messageSeq,
        ...(noTools !== undefined && { noTools }),
      };
      await tx
        .insert(ideaRounds)
        .values({ userId, spaceId, ...row })
        .onConflictDoUpdate({ target: [ideaRounds.userId, ideaRounds.spaceId], set: row });
      return ended;
    });
    if (saved === 'ideas') this.phones.tellIdeas(userId, spaceId);
    return saved;
  }
}
