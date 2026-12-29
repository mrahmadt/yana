import type { Readable } from 'node:stream';
import { COMPUTER_PROBLEMS, type ComputerApp, type ComputerFiles, type ComputerView } from '@app/contracts';
import { untranslated } from '@app/text';
import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { and, asc, count, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { ChatEvents } from '../chat/events';
import type { Config } from '../config';
import type { Db } from '../db';
import {
  approvals,
  assistants,
  chats,
  computerCalls,
  computerCopies,
  computerJobs,
  computerRemovals,
  computers,
  files,
  messages,
  screenPictures,
  spaces,
  user,
  writerId,
} from '../db/schema';
import { ConflictException } from '../errors';
import { diskName } from '../files/text';
import { noteError } from '../quiet-errors';
import { ServerSettingsService } from '../settings/server-settings.service';
import { SettingsStore } from '../settings/settings-store';
import { CONFIG, DB } from '../tokens';
import {
  type BrowserAnswer,
  type BrowserRequest,
  type ComputerClient,
  ComputerServiceError,
  computerClient,
  computerSaid,
  type JobAnswer,
  type JobOp,
  type ProgramSpec,
  type RunResult,
  type RunSpec,
  type ScreenAction,
  type ScreenAnswer,
} from './client';

const MINUTE_MS = 60_000;
// Failures that stay until someone acts; the others (no room, the service away) pass, and the next start tries again.
const LASTING = new Set<string>(COMPUTER_PROBLEMS);

// What the assistant's work on its computer is doing now, for its line in the chat: starting the computer, waiting
// while the person has control of it, or running.
export type WorkState = 'starting' | 'waiting' | 'queued' | 'running' | { usedBy: string };
// The work that uses the browser and the screen: a reply or a routine's run, by its workflow, and how others name it.
export type Holder = { id: string; name: string };
// The browser and the screen are one work's until it ends, or until it has not used them for this long, as while it
// waits for the person.
const HELD_IDLE_MS = 10 * MINUTE_MS;
// How long other work waits for them.
const HELD_WAIT_MS = 15 * MINUTE_MS;
// How long a screen call waits for another one on the same computer.
const SCREEN_TURN_MS = 120_000;
const PICTURES_KEPT_MS = 30 * 24 * 3_600_000;
const COPIES_KEPT_MS = 7 * 24 * 3_600_000;

type RemovalTargets = { assistantIds?: string[]; spaceIds?: string[] };

// Assistants' computers: the state the settings show, Start and Stop, sleep after idle, and the removals that follow
// a deletion. Docker itself is reached only through the computer service.
@Injectable()
export class ComputersService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('Computers');
  private readonly client: ComputerClient | null;
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  // Whether the last check found the service away, so that it is logged once and again when it is back.
  private away = false;
  // Until the first check after Yana starts: a computer that was awake before and is not now (the server restarted) is
  // asleep, not started again, unless it is Always on.
  private booting = true;
  // Assistants whose computer the person stopped, restarted or rebuilt a moment ago: a command it ended says so.
  private readonly ending = new Set<string>();
  // Assistants whose computer the person controls now: their work waits until it is handed back.
  private readonly controlled = new Map<string, { done: Promise<void>; release: () => void }>();
  // Computers whose screen the person used since the assistant's last screen call: its next actions are not done, it
  // gets the screen as it is now instead.
  private readonly handedBack = new Set<string>();
  // The work that has each computer's browser and screen, how many of its calls run, and when others may take them.
  private readonly held = new Map<string, Holder & { calls: number; freeAt: number }>();
  // Work that lost them to other work: its next steps are not done, it gets the page as it is now instead.
  private readonly lost = new Set<string>();
  // Told when a computer's browser and screen may be free.
  private readonly waiters = new Map<string, Set<() => void>>();
  // The screen's turns, one call at a time on each computer: the end of the last call in line.
  private readonly screenTurns = new Map<string, Promise<void>>();
  // Always on computers that found no room: logged once until one starts.
  private readonly noRoom = new Set<string>();
  // Assistants whose computer is working for them now, with how many commands: it is not put to sleep under them.
  private readonly busy = new Map<string, number>();
  // When each computer's Chrome was last used through Yana (a browser tool, a screen tool, the person's screen view):
  // a Chrome not used for the idle time is closed on a computer that stays awake. In memory only: after a restart of
  // Yana a Chrome stays until it is used again or its computer sleeps.
  private readonly browserUsed = new Map<string, number>();

  // Assistants and spaces whose files are being restored: their computers do not start.
  private readonly restoring = new Set<string>();
  private readonly starts = new Map<string, Promise<void>>();

  // Whether computers are kept off the server's private network.
  readonly restricted: boolean;

  // Whether this server has computers at all.
  get on(): boolean {
    return this.client !== null;
  }

  constructor(
    @Inject(CONFIG) config: Config,
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(ServerSettingsService) private readonly serverSettings: ServerSettingsService,
    @Inject(ChatEvents) private readonly events: ChatEvents,
  ) {
    this.restricted = config.COMPUTERS_NETWORK === 'restricted';
    this.client = config.COMPUTERS_SECRET ? computerClient(config.COMPUTERS_URL, config.COMPUTERS_SECRET) : null;
  }

  async onApplicationBootstrap() {
    if (!this.client) return;
    // A start that was under way when the server stopped did not finish here; Docker says what came of it.
    await this.db.update(computers).set({ state: 'asleep' }).where(eq(computers.state, 'starting'));
    this.timer = setInterval(() => void this.tick(), MINUTE_MS);
    this.timer.unref();
    void this.tick();
  }

  async beforeApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
    await this.ticking;
  }

  async view(assistantId: string, enabled: boolean): Promise<ComputerView> {
    const base = { enabled, problem: null, off: null, sizes: await this.serverSettings.computerSizes() };
    if (!this.client) return { ...base, state: 'off', off: 'not-set-up' };
    let status: Awaited<ReturnType<ComputerClient['status']>>;
    try {
      status = await this.client.status();
    } catch {
      return { ...base, state: 'off', off: 'unreachable' };
    }
    if (!status.docker) return { ...base, state: 'off', off: 'docker' };
    if (!status.image) return { ...base, state: 'off', off: 'image' };
    const [row] = await this.db.select().from(computers).where(eq(computers.assistantId, assistantId));
    if (row?.state === 'starting') return { ...base, state: 'starting' };
    if (row?.state === 'problem')
      return { ...base, state: 'problem', problem: row.problem, problemKey: computerSaid(row.problem ?? '').textKey };
    const live = await this.client.one(assistantId).catch(() => null);
    if (!live) return { ...base, state: 'off', off: 'unreachable' };
    const [running] = await this.db
      .select({ n: count() })
      .from(computerJobs)
      .where(and(eq(computerJobs.assistantId, assistantId), eq(computerJobs.status, 'running')));
    return { ...base, state: !live.exists ? 'none' : live.running ? 'ready' : 'asleep', jobs: running?.n ?? 0 };
  }

  // What every computer and every part of Yana uses now, and their storage, which takes seconds to measure.
  async usage() {
    return this.need().usage();
  }
  async storage() {
    return this.need().storage();
  }

  // Makes or wakes the assistant's computer and waits until it is ready. A start that fails for a lasting reason is
  // tried once more; then the failure is kept as the computer's problem and thrown.
  start(assistantId: string): Promise<void> {
    const started = this.startNow(assistantId);
    this.starts.set(assistantId, started);
    void started
      .catch(() => {})
      .then(() => {
        if (this.starts.get(assistantId) === started) this.starts.delete(assistantId);
      });
    return started;
  }

  private async startNow(assistantId: string): Promise<void> {
    const client = this.need();
    const [assistant] = await this.db
      .select({
        spaceId: assistants.spaceId,
        userId: assistants.userId,
        enabled: assistants.computer,
        size: assistants.computerSize,
      })
      .from(assistants)
      .where(eq(assistants.id, assistantId));
    if (!assistant) throw new ComputerServiceError('gone', 'This assistant no longer exists');
    if (!assistant.enabled) throw new ComputerServiceError('disabled', 'Turn on the computer first');
    if (this.restoring.has(assistantId) || this.restoring.has(assistant.spaceId))
      throw new ComputerServiceError(
        'restoring',
        'Files on this computer are being restored from a backup. Try again when that is done.',
      );
    const timeZone = await this.timeZoneOf(assistant);
    const size = await this.serverSettings.computerSize(assistant.size);
    const [was] = await this.db
      .select({ state: computers.state })
      .from(computers)
      .where(eq(computers.assistantId, assistantId));
    await this.db
      .insert(computers)
      .values({ assistantId, state: 'starting' })
      .onConflictDoUpdate({
        target: computers.assistantId,
        set: { state: 'starting', problem: null, problemCode: null },
      });
    const spec = { spaceId: assistant.spaceId, ...size, timeZone };
    let result: Awaited<ReturnType<ComputerClient['ensure']>>['result'];
    try {
      result = await client
        .ensure(assistantId, spec)
        .catch((error) => {
          if (!(error instanceof ComputerServiceError && LASTING.has(error.code))) throw error;
          return client.ensure(assistantId, spec);
        })
        .then((answer) => answer.result);
    } catch (error) {
      const code = error instanceof ComputerServiceError ? error.code : 'docker';
      const lasting = LASTING.has(code);
      await this.db
        .update(computers)
        .set(
          lasting
            ? { state: 'problem', problem: error instanceof Error ? error.message : String(error), problemCode: code }
            : { state: 'asleep' },
        )
        .where(eq(computers.assistantId, assistantId));
      if (lasting) this.tell(assistant.userId, assistantId, true);
      throw error;
    }
    // Before anything else runs on it.
    await this.dropCopies([assistantId]);
    await this.db
      .update(computers)
      .set({
        state: 'ready',
        problem: null,
        problemCode: null,
        lastUsedAt: new Date(),
        // A newer image (a Yana update) made it again: programs installed with sudo are gone. A rebuild says so itself.
        ...(result === 'replaced' && { notice: sql`coalesce(${computers.notice}, 'updated')` }),
      })
      .where(eq(computers.assistantId, assistantId));
    if (was?.state === 'problem') this.tell(assistant.userId, assistantId, false);
  }

  // Stops the computers that use an assistant's home or a space's shared folder, and keeps them from starting until the
  // returned function is called. `restored`: their next call says that files changed.
  async block(id: string): Promise<(restored: boolean) => Promise<void>> {
    this.restoring.add(id);
    const release = async (restored: boolean) => {
      this.restoring.delete(id);
      if (restored)
        await this.db.update(computers).set({ notice: 'restored' }).where(inArray(computers.assistantId, ids));
    };
    let ids: string[] = [];
    try {
      const affected = await this.db
        .select({ id: assistants.id })
        .from(assistants)
        .where(or(eq(assistants.id, id), eq(assistants.spaceId, id)));
      ids = affected.map((row) => row.id);
      // A start that began before.
      await Promise.allSettled(ids.map((each) => this.starts.get(each)));
      for (const each of await this.need().list())
        if (each.running && ids.includes(each.assistantId)) await this.stop(each.assistantId);
      return release;
    } catch (error) {
      await release(false);
      throw error;
    }
  }

  private async ownerOf(assistantId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ userId: assistants.userId })
      .from(assistants)
      .where(eq(assistants.id, assistantId));
    return row?.userId ?? null;
  }

  // A command that the person's Stop, Restart or Rebuild ends is told so, not "result unknown".
  private ended(assistantId: string) {
    this.ending.add(assistantId);
    setTimeout(() => this.ending.delete(assistantId), 10_000).unref();
  }

  // Stops the computer and starts it again.
  async restart(assistantId: string): Promise<void> {
    await this.stop(assistantId);
    await this.start(assistantId);
  }

  // A new system: the container goes, the home and the shared folder stay, and a new one starts at once. The next
  // computer call says that programs installed with sudo are gone.
  async rebuild(assistantId: string): Promise<void> {
    const client = this.need();
    const owner = await this.ownerOf(assistantId);
    const [was] = await this.db.select().from(computers).where(eq(computers.assistantId, assistantId));
    const made = (await client.one(assistantId)).exists;
    this.ended(assistantId);
    await client.remove(assistantId, true);
    // A computer that was never made gets no notice: nothing was installed on it.
    if (was && made)
      await this.db.update(computers).set({ notice: 'rebuilt' }).where(eq(computers.assistantId, assistantId));
    await this.start(assistantId);
    if (was?.state === 'problem' && owner) this.tell(owner, assistantId, false);
  }

  // What the assistant's computer calls say once: its computer was rebuilt or updated since the last call. Taken, so
  // that it is said once.
  async takeNotice(assistantId: string): Promise<'rebuilt' | 'updated' | 'restored' | null> {
    const [was] = await this.db
      .select({ notice: computers.notice })
      .from(computers)
      .where(and(eq(computers.assistantId, assistantId), isNotNull(computers.notice)));
    if (!was?.notice) return null;
    const taken = await this.db
      .update(computers)
      .set({ notice: null })
      .where(and(eq(computers.assistantId, assistantId), eq(computers.notice, was.notice)))
      .returning({ notice: computers.notice });
    return taken.length > 0 ? was.notice : null;
  }

  // Which of these assistants' computers are in Problem, for the sidebar.
  async problems(assistantIds: string[]): Promise<Set<string>> {
    if (!this.client || assistantIds.length === 0) return new Set();
    const rows = await this.db
      .select({ id: computers.assistantId })
      .from(computers)
      .where(and(inArray(computers.assistantId, assistantIds), eq(computers.state, 'problem')));
    return new Set(rows.map((row) => row.id));
  }

  // The owner's open pages: the computer's Problem mark comes or goes.
  private tell(userId: string, assistantId: string, problem: boolean) {
    this.events.publish(userId, { type: 'computer', assistantId, problem });
  }

  // The space's time zone, else the person's, else the server's.
  private async timeZoneOf(assistant: { spaceId: string; userId: string }): Promise<string> {
    const [space] = await this.db
      .select({ timeZone: spaces.timeZone })
      .from(spaces)
      .where(eq(spaces.id, assistant.spaceId));
    const [person] = await this.db.select({ timeZone: user.timeZone }).from(user).where(eq(user.id, assistant.userId));
    return space?.timeZone ?? person?.timeZone ?? (await this.settings.get()).timeZone;
  }

  // Runs one of the assistant's commands on its computer and waits for it. `signal` (Stop in the chat) ends the
  // command on the computer.
  run(
    assistantId: string,
    input: Omit<RunSpec, 'timeZone'>,
    signal: AbortSignal,
    state: (now: WorkState) => void,
  ): Promise<RunResult> {
    return this.use(
      assistantId,
      state,
      (timeZone) =>
        this.need()
          .run(assistantId, { ...input, timeZone }, signal)
          .catch((error) => {
            if (error instanceof ComputerServiceError && error.code === 'lost' && this.ending.has(assistantId))
              throw new ComputerServiceError('ended', 'The computer was stopped from its settings');
            throw error;
          }),
      signal,
    );
  }

  // The background jobs on the assistant's computer. It is not woken for them: asleep, it has none.
  jobs(assistantId: string, op: JobOp, ids: string[]): Promise<JobAnswer> {
    return this.need().jobs(assistantId, op, ids);
  }

  // One of the file tools on the assistant's computer: the program's answer, `ok` with the result or `ok: false` with
  // `error` and `message`.
  file(
    assistantId: string,
    request: { op: string; cwd: string } & Record<string, unknown>,
    signal: AbortSignal,
    state: (now: WorkState) => void,
  ): Promise<Record<string, unknown>> {
    return this.use(assistantId, state, (timeZone) => this.need().file(assistantId, { ...request, timeZone }), signal);
  }

  // One file of its home or the shared folder, given to `keep` as it comes.
  take<T>(
    assistantId: string,
    path: string,
    keep: (content: AsyncIterable<Uint8Array>) => Promise<T>,
    signal: AbortSignal,
    state: (now: WorkState) => void,
  ): Promise<T> {
    return this.use(assistantId, state, () => this.need().take(assistantId, path, keep, signal), signal);
  }

  // The same for the person, from the computer window: also while the person has control, when the assistant waits.
  recentFiles(assistantId: string): Promise<ComputerFiles> {
    return this.use(
      assistantId,
      () => {},
      () => this.need().recent(assistantId),
      undefined,
      true,
    );
  }

  takeForPerson<T>(
    assistantId: string,
    path: string,
    keep: (content: AsyncIterable<Uint8Array>, size: number) => Promise<T>,
    signal: AbortSignal,
    // Of any size, for a download.
    whole: boolean,
  ): Promise<T> {
    return this.use(
      assistantId,
      () => {},
      () => this.need().take(assistantId, path, keep, signal, whole),
      signal,
      true,
    );
  }

  // Puts a read-only copy of one of the person's files on the computer, with the file's newest content, and gives its
  // path. `open`: the file's name and bytes, asked for once the computer runs.
  giveCopy(
    assistantId: string,
    fileId: string,
    open: () => Promise<{ name: string; size: number; content: Readable }>,
    signal: AbortSignal,
    state: (now: WorkState) => void,
  ): Promise<string> {
    return this.use(
      assistantId,
      state,
      async () => {
        const mine = and(eq(computerCopies.assistantId, assistantId), eq(computerCopies.fileId, fileId));
        const [was] = await this.db.select().from(computerCopies).where(mine);
        const { content, ...file } = await open();
        let name: string;
        try {
          ({ name } = await this.need().give(
            assistantId,
            { size: file.size, name: diskName(file.name), old: was?.name ?? '' },
            content,
            signal,
          ));
        } finally {
          content.destroy();
        }
        // A copy that had this name before is gone: the assistant removed it.
        await this.db
          .delete(computerCopies)
          .where(
            and(
              eq(computerCopies.assistantId, assistantId),
              eq(computerCopies.name, name),
              ne(computerCopies.fileId, fileId),
            ),
          );
        const values = { name, takenAt: new Date() };
        await this.db
          .insert(computerCopies)
          .values({ assistantId, fileId, ...values })
          .onConflictDoUpdate({ target: [computerCopies.assistantId, computerCopies.fileId], set: values });
        return `/home/yana/Files/${name}`;
      },
      signal,
    );
  }

  // Removes the copies on these running computers whose time is over or whose file was deleted. One that fails is tried
  // again at the next check.
  private async dropCopies(assistantIds: string[]): Promise<void> {
    const due = await this.db
      .select({ assistantId: computerCopies.assistantId, fileId: computerCopies.fileId, name: computerCopies.name })
      .from(computerCopies)
      .leftJoin(files, eq(files.id, computerCopies.fileId))
      .where(
        and(
          inArray(computerCopies.assistantId, assistantIds),
          or(isNull(files.id), lt(computerCopies.takenAt, new Date(Date.now() - COPIES_KEPT_MS))),
        ),
      )
      .limit(200);
    for (const assistantId of new Set(due.map((each) => each.assistantId))) {
      const gone = due.filter((each) => each.assistantId === assistantId);
      try {
        await this.need().drop(
          assistantId,
          gone.map((each) => each.name),
        );
        await this.db.delete(computerCopies).where(
          and(
            eq(computerCopies.assistantId, assistantId),
            inArray(
              computerCopies.fileId,
              gone.map((each) => each.fileId),
            ),
          ),
        );
      } catch (error) {
        noteError('computers', error);
        this.logger.warn(`Old copies of files on the computer of ${assistantId}: ${(error as Error).message}`);
      }
    }
  }

  // Starts a plugin's program on the assistant's computer, woken for it: a byte stream to the program, which ends with
  // the stream. Until then the computer stays awake.
  program(
    assistantId: string,
    spec: Omit<ProgramSpec, 'timeZone'>,
    signal: AbortSignal,
    state: (now: WorkState) => void,
  ) {
    return this.use(
      assistantId,
      state,
      async (timeZone) => {
        const stream = await this.need().program(assistantId, { ...spec, timeZone });
        stream.once('close', this.hold(assistantId));
        return stream;
      },
      signal,
    );
  }

  // The screen's passwords and a byte stream to it, for the person's screen view (ScreenService).
  screenPasswords(assistantId: string) {
    return this.need().screenPasswords(assistantId);
  }

  screen(assistantId: string) {
    return this.need().screen(assistantId);
  }

  // Only while the person has control: otherwise the window would come over the assistant's work.
  async openApp(assistantId: string, app: ComputerApp) {
    if (!this.controlled.has(assistantId)) throw new ConflictException(untranslated('Take control first'));
    await this.need().openApp(assistantId, app);
  }

  // The assistant's screen tools: its actions on the screen, then a picture of it. After the person used the screen,
  // the actions are not done (`handedBack`): the screen is shown as it is now.
  async screenAct(
    assistantId: string,
    actions: ScreenAction[],
    signal: AbortSignal,
    state: (now: WorkState) => void,
    holder?: Holder,
  ): Promise<{ answer: ScreenAnswer; handedBack: boolean; byWork?: boolean }> {
    return this.screenTurn(assistantId, signal, state, holder, async (started, lost) => {
      const person = this.handedBack.delete(assistantId);
      const handedBack = (person || lost) && actions.length > 0;
      try {
        const answer = await this.need().screenAct(assistantId, {
          actions: handedBack ? [] : actions,
          ...(started && { settleMs: 4000 }),
        });
        return { answer, handedBack, byWork: !person };
      } catch (error) {
        // Not looked at after all: the next call looks first.
        if (person && handedBack) this.handedBack.add(assistantId);
        if (lost && holder) this.lost.add(holder.id);
        throw error;
      }
    });
  }

  // The assistant's browser tools on the computer's Chrome. After the person used the screen, steps are not done
  // (`handedBack`): the page is read as it is now.
  async browser(
    assistantId: string,
    request: BrowserRequest,
    signal: AbortSignal,
    state: (now: WorkState) => void,
    holder?: Holder,
  ): Promise<{ answer: BrowserAnswer; handedBack: boolean; byWork?: boolean }> {
    return this.screenTurn(assistantId, signal, state, holder, async (_started, lost) => {
      // Any browser call is the fresh look; an act's steps are then not done.
      const person = this.handedBack.delete(assistantId);
      const handedBack = (person || lost) && request.tool === 'act';
      try {
        const answer = await this.need().browser(assistantId, handedBack ? { tool: 'read' } : request);
        return { answer, handedBack, byWork: !person };
      } catch (error) {
        if (person) this.handedBack.add(assistantId);
        if (lost && holder) this.lost.add(holder.id);
        throw error;
      }
    });
  }

  // The browser and the screen for one work, a reply or a routine's run: other work waits until it ends. True when
  // other work had them since this one's last call.
  private async takeScreen(
    assistantId: string,
    holder: Holder,
    signal: AbortSignal,
    state: (now: WorkState) => void,
  ): Promise<boolean> {
    const until = Date.now() + HELD_WAIT_MS;
    for (;;) {
      const now = this.held.get(assistantId);
      const free = !now || now.id === holder.id || (now.calls === 0 && now.freeAt <= Date.now());
      if (free) {
        if (now && now.id !== holder.id) this.lost.add(now.id);
        const calls = now?.id === holder.id ? now.calls : 0;
        this.held.set(assistantId, { ...holder, calls: calls + 1, freeAt: 0 });
        return this.lost.delete(holder.id);
      }
      if (signal.aborted) throw new ComputerServiceError('stopped', 'Stopped');
      if (Date.now() >= until)
        throw new ComputerServiceError('busy', `The browser and the screen are still used by ${now.name}`);
      state({ usedBy: now.name });
      if (signal.aborted) continue;
      await new Promise<void>((resolve) => {
        const waiting = this.waiters.get(assistantId) ?? new Set();
        this.waiters.set(assistantId, waiting);
        const wait = Math.min(until, now.calls ? until : now.freeAt) - Date.now();
        const go = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', go);
          waiting.delete(go);
          resolve();
        };
        const timer = setTimeout(go, Math.max(50, wait));
        signal.addEventListener('abort', go, { once: true });
        waiting.add(go);
      });
    }
  }

  private wake(assistantId: string) {
    for (const go of [...(this.waiters.get(assistantId) ?? [])]) go();
  }

  // The work has ended: the browser and the screen are free.
  letGo(assistantId: string, id: string) {
    this.lost.delete(id);
    if (this.held.get(assistantId)?.id !== id) return;
    this.held.delete(assistantId);
    this.wake(assistantId);
  }

  // The work waits for the person's answer on a card: other work may take them meanwhile.
  lend(assistantId: string, id: string) {
    const now = this.held.get(assistantId);
    if (now?.id !== id) return;
    now.freeAt = 0;
    this.wake(assistantId);
  }

  private async screenTurn<T>(
    assistantId: string,
    signal: AbortSignal,
    state: (now: WorkState) => void,
    holder: Holder | undefined,
    work: (started: boolean, lost: boolean) => Promise<T>,
  ): Promise<T> {
    if (!holder) return this.oneTurn(assistantId, signal, state, (started) => work(started, false));
    const lost = await this.takeScreen(assistantId, holder, signal, state);
    try {
      return await this.oneTurn(assistantId, signal, state, (started) => work(started, lost));
    } finally {
      const now = this.held.get(assistantId);
      if (now?.id === holder.id) {
        now.calls--;
        now.freeAt = Date.now() + HELD_IDLE_MS;
        this.wake(assistantId);
      }
    }
  }

  // One screen or browser call at a time on each computer: another waits for its turn, two minutes at most. `work` is
  // told whether this call started the computer (its desktop draws for a few seconds).
  private async oneTurn<T>(
    assistantId: string,
    signal: AbortSignal,
    state: (now: WorkState) => void,
    work: (started: boolean) => Promise<T>,
  ): Promise<T> {
    const before = this.screenTurns.get(assistantId);
    let end = () => {};
    const mine = new Promise<void>((resolve) => {
      end = resolve;
    });
    const line = (before ?? Promise.resolve()).then(() => mine);
    this.screenTurns.set(assistantId, line);
    void line.then(() => {
      if (this.screenTurns.get(assistantId) === line) this.screenTurns.delete(assistantId);
    });
    try {
      if (before) {
        state('queued');
        let timer: NodeJS.Timeout | undefined;
        const turn = await Promise.race([
          before.then(() => 'mine' as const),
          new Promise<'late'>((resolve) => {
            timer = setTimeout(() => resolve('late'), SCREEN_TURN_MS);
          }),
          new Promise<'stopped'>((resolve) => {
            if (signal.aborted) resolve('stopped');
            signal.addEventListener('abort', () => resolve('stopped'), { once: true });
          }),
        ]);
        clearTimeout(timer);
        if (turn === 'stopped') throw new ComputerServiceError('stopped', 'Stopped');
        if (turn === 'late') throw new ComputerServiceError('busy', 'The screen is busy with other work');
      }
      let started = false;
      return await this.use(
        assistantId,
        (now) => {
          if (now === 'starting') started = true;
          state(now);
        },
        () => work(started),
        signal,
      );
    } finally {
      this.browserUsed.set(assistantId, Date.now());
      end();
    }
  }

  // Keeps the computer awake while the person's screen view is open. Returns the function that lets it go.
  hold(assistantId: string): () => void {
    this.busy.set(assistantId, (this.busy.get(assistantId) ?? 0) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.browserUsed.set(assistantId, Date.now());
      this.free(assistantId);
      void this.touch(assistantId).catch(() => {});
    };
  }

  // The person takes control of the screen: the assistant's work waits until the returned function hands it back.
  takeControl(assistantId: string): () => void {
    this.controlled.get(assistantId)?.release();
    let release = () => {};
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entry = {
      done,
      release: () => {
        if (this.controlled.get(assistantId) === entry) this.controlled.delete(assistantId);
        this.handedBack.add(assistantId);
        release();
      },
    };
    this.controlled.set(assistantId, entry);
    return entry.release;
  }

  private free(assistantId: string) {
    const left = (this.busy.get(assistantId) ?? 1) - 1;
    if (left > 0) this.busy.set(assistantId, left);
    else this.busy.delete(assistantId);
  }

  // While the person has control, the work waits; Stop in the chat ends the wait.
  private async whileControlled(assistantId: string, signal: AbortSignal | undefined, state: (now: WorkState) => void) {
    let waited = false;
    for (let held = this.controlled.get(assistantId); held; held = this.controlled.get(assistantId)) {
      if (!waited) state('waiting');
      waited = true;
      await new Promise<void>((resolve, reject) => {
        const stopped = () => reject(new ComputerServiceError('stopped', 'Stopped'));
        if (signal?.aborted) return stopped();
        signal?.addEventListener('abort', stopped, { once: true });
        void held.done.then(() => {
          signal?.removeEventListener('abort', stopped);
          resolve();
        });
      });
    }
    if (waited) state('running');
  }

  // Work for the assistant on its computer (`person`: for its person, who does not wait for the person's own control). A computer that is not running is started first, and `state` is told before
  // and after; one in Problem fails at once with its reason. While the work runs, the computer is not put to sleep.
  private async use<T>(
    assistantId: string,
    state: (now: WorkState) => void,
    work: (timeZone: string) => Promise<T>,
    signal?: AbortSignal,
    person = false,
  ): Promise<T> {
    const client = this.need();
    const [assistant] = await this.db
      .select({ spaceId: assistants.spaceId, userId: assistants.userId })
      .from(assistants)
      .where(eq(assistants.id, assistantId));
    if (!assistant) throw new ComputerServiceError('gone', 'This assistant no longer exists');
    const [row] = await this.db.select().from(computers).where(eq(computers.assistantId, assistantId));
    if (row?.state === 'problem')
      throw new ComputerServiceError(row.problemCode ?? 'docker', row.problem ?? 'The computer has a problem');
    this.busy.set(assistantId, (this.busy.get(assistantId) ?? 0) + 1);
    try {
      const timeZone = await this.timeZoneOf(assistant);
      const wake = async () => {
        state('starting');
        await this.start(assistantId);
        state('running');
      };
      if (!person) await this.whileControlled(assistantId, signal, state);
      if (!(await client.one(assistantId)).running) await wake();
      else await this.touch(assistantId);
      try {
        return await work(timeZone);
      } catch (error) {
        // Put to sleep between the check and the work: woken once more.
        if (!(error instanceof ComputerServiceError && error.code === 'asleep')) throw error;
        await wake();
        return await work(timeZone);
      }
    } finally {
      const left = (this.busy.get(assistantId) ?? 1) - 1;
      if (left > 0) this.busy.set(assistantId, left);
      else this.busy.delete(assistantId);
      await this.touch(assistantId).catch(() => {});
    }
  }

  private async touch(assistantId: string) {
    await this.db.update(computers).set({ lastUsedAt: new Date() }).where(eq(computers.assistantId, assistantId));
  }

  // Records a reply's command before it is sent. False: it was recorded before, by a try of the reply that a restart
  // ended, so it may have run already.
  async firstSend(workflowId: string, callId: string): Promise<boolean> {
    const added = await this.db
      .insert(computerCalls)
      .values({ workflowId, callId })
      .onConflictDoNothing()
      .returning({ callId: computerCalls.callId });
    return added.length > 0;
  }

  async stop(assistantId: string): Promise<void> {
    const client = this.need();
    this.browserUsed.delete(assistantId);
    this.ended(assistantId);
    const [was] = await this.db
      .select({ state: computers.state, userId: assistants.userId })
      .from(computers)
      .innerJoin(assistants, eq(assistants.id, computers.assistantId))
      .where(eq(computers.assistantId, assistantId));
    // Asleep first, so that the minute's check does not start it again while it stops.
    await this.db
      .update(computers)
      .set({ state: 'asleep', problem: null, problemCode: null })
      .where(eq(computers.assistantId, assistantId));
    await client.stop(assistantId);
    if (was?.state === 'problem') this.tell(was.userId, assistantId, false);
  }

  // Records what the computer service must remove, before the rows go: an assistant's computer and home, a space's
  // shared folder. `db` may be a transaction.
  async recordRemovals(db: Pick<Db, 'insert'>, targets: RemovalTargets): Promise<void> {
    if (!this.client) return;
    const rows = [
      ...(targets.assistantIds ?? []).map((targetId) => ({ kind: 'assistant' as const, targetId })),
      ...(targets.spaceIds ?? []).map((targetId) => ({ kind: 'space' as const, targetId })),
    ];
    if (rows.length > 0) await db.insert(computerRemovals).values(rows);
  }

  // A person's assistants and spaces, recorded before the person is deleted. If the deletion fails, the minute's
  // check drops the rows of what still exists.
  async recordPersonRemovals(userId: string): Promise<void> {
    if (!this.client) return;
    const [owned, places] = await Promise.all([
      this.db.select({ id: assistants.id }).from(assistants).where(eq(assistants.userId, userId)),
      this.db.select({ id: spaces.id }).from(spaces).where(eq(spaces.userId, userId)),
    ]);
    await this.recordRemovals(this.db, {
      assistantIds: owned.map((row) => row.id),
      spaceIds: places.map((row) => row.id),
    });
  }

  // Once a minute, and after a deletion: removals, then sleep for idle computers. One check at a time; a call made
  // during a check runs a new one after it, so that it sees what changed. Never throws.
  tick(): Promise<void> {
    if (!this.client) return Promise.resolve();
    const run = () =>
      this.check().catch((error) => {
        noteError('computers', error);
        this.logger.warn(`Computer check failed: ${error instanceof Error ? error.message : error}`);
      });
    const next = (this.ticking ?? Promise.resolve()).then(run);
    this.ticking = next;
    void next.finally(() => {
      if (this.ticking === next) this.ticking = null;
    });
    return next;
  }

  private async check() {
    const client = this.need();
    let listed: Awaited<ReturnType<ComputerClient['list']>>;
    try {
      listed = await client.list();
    } catch (error) {
      noteError('computers', error);
      if (!this.away) this.logger.warn(`The computer service does not answer: ${(error as Error).message}`);
      this.away = true;
      return;
    }
    if (this.away) this.logger.log('The computer service answers again');
    this.away = false;
    await this.db.delete(computerCalls).where(lt(computerCalls.createdAt, new Date(Date.now() - 24 * 60 * MINUTE_MS)));
    // What was removed is listed again without it.
    if (await this.removeWaiting(client)) listed = await client.list();
    await this.keepAwake(listed);
    // Pictures of the screens are kept for 30 days.
    await this.db
      .delete(screenPictures)
      .where(lt(screenPictures.createdAt, new Date(Date.now() - PICTURES_KEPT_MS)))
      .catch((error) => this.logger.warn(`Old screen pictures: ${(error as Error).message}`));
    if (listed.length === 0) return;
    const awake = listed.filter((each) => each.running).map((each) => each.assistantId);
    if (awake.length > 0) await this.dropCopies(awake);
    const { sleepAfterMinutes } = await this.serverSettings.computers();
    const idleBefore = Date.now() - sleepAfterMinutes * MINUTE_MS;
    const ids = listed.map((each) => each.assistantId);
    const [known, waiting, rows, needed, jobs] = await Promise.all([
      this.db
        .select({ id: assistants.id, enabled: assistants.computer, alwaysOn: assistants.alwaysOn })
        .from(assistants)
        .where(inArray(assistants.id, ids)),
      this.db
        .select({ id: computerRemovals.targetId })
        .from(computerRemovals)
        .where(and(eq(computerRemovals.kind, 'assistant'), inArray(computerRemovals.targetId, ids))),
      this.db.select().from(computers).where(inArray(computers.assistantId, ids)),
      // A card that waits for the person with a page or the screen as it is keeps its computer awake.
      this.db
        .selectDistinct({ id: writerId })
        .from(approvals)
        .innerJoin(messages, eq(messages.id, approvals.messageId))
        .innerJoin(chats, eq(chats.id, messages.chatId))
        .where(
          and(
            inArray(approvals.tool, ['computer_needs_you', 'browser_act']),
            eq(approvals.state, 'waiting'),
            inArray(writerId, ids),
          ),
        ),
      // So does a background job that runs.
      this.db
        .selectDistinct({ id: computerJobs.assistantId })
        .from(computerJobs)
        .where(and(eq(computerJobs.status, 'running'), inArray(computerJobs.assistantId, ids))),
    ]);
    const cards = new Set(needed.map((row) => row.id));
    const needsYou = new Set([...needed, ...jobs].map((row) => row.id));
    const assistantsById = new Map(known.map((row) => [row.id, row]));
    const removing = new Set(waiting.map((row) => row.id));
    const rowsById = new Map(rows.map((row) => [row.assistantId, row]));
    for (const each of listed) {
      // One computer that fails does not keep the others awake.
      try {
        const assistant = assistantsById.get(each.assistantId);
        if (!assistant) {
          // A computer whose assistant is unknown here (a database restored from an older backup, say): its
          // container goes, its home stays.
          if (!removing.has(each.assistantId)) await client.remove(each.assistantId, true);
          continue;
        }
        if (!each.running) continue;
        if (!(assistant.enabled && (this.busy.has(each.assistantId) || needsYou.has(each.assistantId)))) {
          const row = rowsById.get(each.assistantId);
          const idle = (row?.lastUsedAt.getTime() ?? 0) < idleBefore;
          if (!assistant.enabled || (idle && !assistant.alwaysOn && row?.state !== 'starting')) {
            await this.stop(each.assistantId);
            continue;
          }
        }
        // It stays awake (Always on, a job, recent commands): a Chrome that nothing has used for the idle time is
        // closed. Not while a call or the person's view is on the computer, a card waits for the person on it, or it
        // was used in the last two minutes (a reply that ran a long command may go back to its page).
        const used = this.browserUsed.get(each.assistantId);
        if (
          used !== undefined &&
          used < idleBefore &&
          !this.busy.has(each.assistantId) &&
          !cards.has(each.assistantId) &&
          (rowsById.get(each.assistantId)?.lastUsedAt.getTime() ?? 0) < Date.now() - 2 * MINUTE_MS
        ) {
          // Asked once: a failure is not tried again every minute. A download is waited for.
          this.browserUsed.delete(each.assistantId);
          const { downloading } = await client.closeBrowser(each.assistantId);
          if (downloading) this.browserUsed.set(each.assistantId, used);
        }
      } catch (error) {
        noteError('computers', error);
        this.logger.warn(`Computer of ${each.assistantId}: ${(error as Error).message}`);
      }
    }
  }

  // Computers that should be awake and are not: one that stopped on its own (it crashed, or Docker restarted) and one
  // that is Always on. Each is started again, once a minute at most; a start that fails twice is a Problem.
  private async keepAwake(listed: Awaited<ReturnType<ComputerClient['list']>>) {
    const booting = this.booting;
    this.booting = false;
    const running = new Set(listed.filter((each) => each.running).map((each) => each.assistantId));
    const wanted = await this.db
      .select({ id: assistants.id, spaceId: assistants.spaceId, alwaysOn: assistants.alwaysOn, state: computers.state })
      .from(assistants)
      .leftJoin(computers, eq(computers.assistantId, assistants.id))
      .where(and(eq(assistants.computer, true), or(eq(assistants.alwaysOn, true), eq(computers.state, 'ready'))));
    for (const each of wanted) {
      if (running.has(each.id) || this.busy.has(each.id)) continue;
      if (this.restoring.has(each.id) || this.restoring.has(each.spaceId)) continue;
      if (each.state === 'problem' || each.state === 'starting') continue;
      try {
        if (booting && !each.alwaysOn)
          await this.db.update(computers).set({ state: 'asleep' }).where(eq(computers.assistantId, each.id));
        else {
          await this.start(each.id);
          this.noRoom.delete(each.id);
        }
      } catch (error) {
        // No room passes: tried each minute, logged once until it starts.
        noteError('computers', error);
        const full = error instanceof ComputerServiceError && error.code === 'no-room';
        if (!full || !this.noRoom.has(each.id))
          this.logger.warn(`Starting the computer of ${each.id} again failed: ${(error as Error).message}`);
        if (full) this.noRoom.add(each.id);
      }
    }
  }

  // Says whether it removed something.
  private async removeWaiting(client: ComputerClient): Promise<boolean> {
    let removed = false;
    // Assistants before spaces, so that a space's folder is no longer in use when it goes.
    const waiting = await this.db
      .select()
      .from(computerRemovals)
      .orderBy(asc(computerRemovals.kind), asc(computerRemovals.createdAt))
      .limit(50);
    for (const row of waiting) {
      try {
        // Recorded before a deletion: while what it names is still there, it waits; after a minute, the deletion
        // failed and the row goes.
        const table = row.kind === 'assistant' ? assistants : spaces;
        const [still] = await this.db.select({ id: table.id }).from(table).where(eq(table.id, row.targetId));
        if (still) {
          if (row.createdAt.getTime() < Date.now() - MINUTE_MS)
            await this.db.delete(computerRemovals).where(eq(computerRemovals.id, row.id));
          continue;
        }
        if (row.kind === 'assistant') await client.remove(row.targetId);
        else await client.removeSpace(row.targetId);
        await this.db.delete(computerRemovals).where(eq(computerRemovals.id, row.id));
        removed = true;
      } catch (error) {
        noteError('computers', error);
        // Logged on the first failure and then once an hour.
        if (row.tries % 60 === 0)
          this.logger.warn(
            `Removing the ${row.kind} ${row.targetId}'s computer things failed: ${(error as Error).message}`,
          );
        await this.db
          .update(computerRemovals)
          .set({ tries: sql`${computerRemovals.tries} + 1`, lastError: error instanceof Error ? error.message : null })
          .where(eq(computerRemovals.id, row.id));
      }
    }
    return removed;
  }

  // Runs the removals now, without waiting for the next minute.
  removeSoon(): void {
    void this.tick();
  }

  private need(): ComputerClient {
    if (!this.client) throw new ComputerServiceError('not-set-up', 'Computers are off on this server');
    return this.client;
  }
}
