import {
  AboutYouHelpSchema,
  type AboutYouHelpStep,
  AboutYouSchema,
  AiAllowedSchema,
  type AssistantCounts,
  type AssistantDetail,
  AssistantUpdateSchema,
  type AssistantView,
  type Dictated,
  defaultKite,
  EFFORT_LEVELS,
  FirstAssistantSchema,
  FirstLanguageSchema,
  type Language,
  type Me,
  type ModelChoices,
  type ModelRef,
  NewSpaceSchema,
  NotificationsSchema,
  type Personality,
  ProfileSchema,
  type ReplyMark,
  SpaceUpdateSchema,
  type SpaceUsage,
  type SpaceView,
  UsagePeriodSchema,
  type VoiceChoice,
  type VoiceList,
  VoiceSampleRequestSchema,
} from '@app/contracts';
import { untranslated } from '@app/text';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AboutYouSuggestions } from '../about-you/suggestions';
import { AiService } from '../ai/ai.service';
import { FirstIdeas } from '../assistants/first-ideas';
import { ChatService } from '../chat/chat.service';
import { ChatSearch } from '../chat/chat-search';
import { ChatSnapshot } from '../chat/events';
import { lastMessages } from '../chat/last-message';
import { ComputersService } from '../computers/computers.service';
import type { Db } from '../db';
import { aiUsage, approvals, assistants, chats, messages, openWork, routines, spaces, user } from '../db/schema';
import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '../errors';
import { DescribeService } from '../files/describe';
import { type AuthedRequest, SessionGuard, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { ManualRuns } from '../routines/run';
import { ServerSettingsService } from '../settings/server-settings.service';
import { SettingsStore } from '../settings/settings-store';
import { UsageService } from '../settings/usage.service';
import { DB } from '../tokens';
import {
  ABOUT_YOU_HELP_MAX_OUTPUT_TOKENS,
  ABOUT_YOU_HELP_SYSTEM,
  aboutYouHelpPrompt,
  parseAboutYouHelp,
} from './about-you-help';

type SpaceRow = typeof spaces.$inferSelect;
type AssistantRow = typeof assistants.$inferSelect;

const spaceView = (row: SpaceRow): SpaceView => ({
  id: row.id,
  name: row.name,
  photo: row.photo,
  timeZone: row.timeZone,
  mainAssistantId: row.mainAssistantId,
});

// What each assistant's chat holds for the sidebar: the chat, its newest reply and what the person has seen.
type Activity = Pick<AssistantView, 'chatId' | 'newest' | 'read' | 'routineSeq' | 'deletedThrough' | 'last'>;
const NO_CHAT: Activity = { chatId: null, newest: null, read: { seq: 0, attempt: 0 } };

const assistantView = (row: AssistantRow, mainId: string | null, activity: Activity = NO_CHAT): AssistantView => ({
  id: row.id,
  spaceId: row.spaceId,
  name: row.name,
  personality: (row.personality as Personality | null) ?? null,
  kite: row.kite ?? defaultKite(row.id),
  photo: row.photo,
  voice: (row.voice as VoiceChoice | null) ?? null,
  about: row.about,
  isMain: row.id === mainId,
  ...activity,
});

// The view with what only the assistant's settings show.
const assistantDetail = (row: AssistantRow, view: AssistantView): AssistantDetail => ({
  ...view,
  instructions: row.instructions,
  model: (row.model as ModelRef | null) ?? null,
  backgroundModel: (row.backgroundModel as ModelRef | null) ?? null,
  effortLevel: row.effortLevel,
  chatSearch: row.chatSearch,
  describeFiles: row.describeFiles,
  suggestions: row.suggestions,
  computer: row.computer,
  computerSize: row.computerSize,
  alwaysOn: row.alwaysOn,
});

const userId = (request: AuthedRequest) => request.user?.id ?? '';

// A person's own account, spaces and assistants. Every query is limited to the signed-in person's rows.
@Controller('api')
export class AppController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(ServerSettingsService) private readonly serverSettings: ServerSettingsService,
    @Inject(DescribeService) private readonly describer: DescribeService,
    @Inject(ChatSearch) private readonly search: ChatSearch,
    @Inject(UsageService) private readonly usage: UsageService,
    @Inject(FirstIdeas) private readonly ideas: FirstIdeas,
    @Inject(ChatService) private readonly chat: ChatService,
    @Inject(ManualRuns) private readonly manual: ManualRuns,
    @Inject(AboutYouSuggestions) private readonly suggestions: AboutYouSuggestions,
    @Inject(ComputersService) private readonly computers: ComputersService,
  ) {}

  // The models a person can choose for an assistant, and the server's defaults. Only each connection's name and chat
  // models: never its address or credential.
  @Get('models')
  @UseGuards(SignedInGuard)
  async models(): Promise<ModelChoices> {
    const [connections, { defaults }, effort] = await Promise.all([
      this.ai.list(),
      this.ai.defaults(),
      this.serverSettings.effort(),
    ]);
    return {
      semanticChatSearch: Boolean(await this.search.embeddingModel(connections)),
      connections: connections.map(({ id, label, models }) => ({ id, label, models })),
      defaults: {
        model: defaults?.assistantModel ?? null,
        backgroundModel: defaults?.backgroundModel ?? null,
        effortLevel: effort.defaultLevel,
        highestLevel: effort.highestLevel,
      },
    };
  }

  // The voices a person can choose for an assistant, from the server's voice connection.
  @Get('voices')
  @UseGuards(SignedInGuard)
  voices(): Promise<VoiceList> {
    return this.ai.voiceList();
  }

  // A short sample of a voice, or of the default voice, as base64.
  @Post('voices/sample')
  @UseGuards(SignedInGuard)
  @HttpCode(200)
  async voiceSample(@Req() request: AuthedRequest, @Body() body: unknown) {
    const { voice } = parseBody(VoiceSampleRequestSchema, body);
    const { audio, mimeType } = await this.ai.personSample(voice, userId(request));
    return { mimeType, data: Buffer.from(audio).toString('base64') };
  }

  // The words of a recording from the phone app: M4A as the body (application/octet-stream). Nothing of it is kept.
  @Post('dictation')
  @UseGuards(SignedInGuard)
  @HttpCode(200)
  async dictation(@Req() request: AuthedRequest): Promise<Dictated> {
    if (!Buffer.isBuffer(request.body) || request.body.length === 0)
      throw new BadRequestException(untranslated('Send the recording as application/octet-stream'));
    return { text: await this.ai.dictate(new Uint8Array(request.body), { userId: userId(request) }) };
  }

  // One step of Help me write About you: the next question, or the draft. Two tries when an answer holds neither.
  @Post('me/about-you/help')
  @UseGuards(SignedInGuard)
  async aboutYouHelp(@Req() request: AuthedRequest, @Body() body: unknown): Promise<AboutYouHelpStep> {
    const input = parseBody(AboutYouHelpSchema, body);
    if (input.finish && !input.notes.trim() && input.answers.every((item) => 'skipped' in item))
      throw new BadRequestException('aboutYou.nothingToWrite');
    let space: { name: string; general: string } | undefined;
    if (input.spaceId) {
      const own = await this.ownSpace(request, input.spaceId);
      const [row] = await this.db
        .select({ aboutYou: user.aboutYou })
        .from(user)
        .where(eq(user.id, userId(request)));
      space = { name: own.name, general: row?.aboutYou ?? '' };
    }
    const call = {
      system: ABOUT_YOU_HELP_SYSTEM,
      prompt: aboutYouHelpPrompt(input, (request.user?.name ?? '').split(' ')[0] ?? '', space),
      maxOutputTokens: ABOUT_YOU_HELP_MAX_OUTPUT_TOKENS,
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const text = await this.ai.replyWithDefault(call, { kind: 'about-you', userId: userId(request) });
      if (text === null) throw new BadRequestException('assistants.writingNeedsAi');
      const step = parseAboutYouHelp(text, input);
      if (step === 'too_long') throw new BadRequestException('aboutYou.notesFull');
      if (step) return step;
    }
    throw new ServiceUnavailableException('aboutYou.aiFailed');
  }

  @Get('me')
  @UseGuards(SessionGuard)
  async me(@Req() request: AuthedRequest): Promise<Me> {
    const [row] = await this.db
      .select()
      .from(user)
      .where(eq(user.id, userId(request)));
    if (!row) throw new NotFoundException(untranslated('No account'));
    const settings = await this.settings.get();
    const rows = await this.db.select().from(spaces).where(eq(spaces.userId, row.id)).orderBy(asc(spaces.createdAt));
    return {
      user: {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role,
        timeZone: row.timeZone,
        language: row.language,
        look: row.look,
        enterSends: row.enterSends,
        photo: row.photo,
        twoFactorEnabled: row.twoFactorEnabled === true,
        notificationsOff: row.notificationsOff,
        approvalMode: await this.ai.approvalMode(row.approvalMode),
      },
      serverName: settings.name,
      serverTimeZone: settings.timeZone,
      mfaRequired: settings.mfaRequired,
      setupFinished: Boolean((settings.setup as { finishedAt?: string }).finishedAt),
      memoryMode: (settings.memory as { mode?: Me['memoryMode'] } | null)?.mode ?? 'off',
      ideas: !settings.ideas?.off,
      readAloud: await this.ai.readAloudView(),
      dictation: await this.ai.dictationName(),
      ai: { companies: await this.ai.outsideCompanies(), allowed: row.aiAllowed },
      spaces: rows.map(spaceView),
    };
  }

  @Put('me/profile')
  @UseGuards(SignedInGuard)
  @HttpCode(204)
  async profile(@Req() request: AuthedRequest, @Body() body: unknown) {
    const input = parseBody(ProfileSchema, body);
    await this.db
      .update(user)
      .set(input)
      .where(eq(user.id, userId(request)));
  }

  // The first use tells the account's language. One that is already there stays, such as another device's, and is
  // the answer. Open as `me` is: the page that sets up two-step sign-in shows it too.
  @Post('me/first-language')
  @UseGuards(SessionGuard)
  @HttpCode(200)
  async firstLanguage(@Req() request: AuthedRequest, @Body() body: unknown): Promise<{ language: Language }> {
    const { language } = parseBody(FirstLanguageSchema, body);
    const own = eq(user.id, userId(request));
    await this.db
      .update(user)
      .set({ language })
      .where(and(own, isNull(user.language)));
    const [row] = await this.db.select({ language: user.language }).from(user).where(own);
    return { language: row?.language ?? language };
  }

  @Put('me/notifications')
  @UseGuards(SignedInGuard)
  @HttpCode(204)
  async notifications(@Req() request: AuthedRequest, @Body() body: unknown) {
    const { off } = parseBody(NotificationsSchema, body);
    await this.db
      .update(user)
      .set({ notificationsOff: [...new Set(off)] })
      .where(eq(user.id, userId(request)));
  }

  @Put('me/ai-allowed')
  @UseGuards(SignedInGuard)
  @HttpCode(204)
  async aiAllowed(@Req() request: AuthedRequest, @Body() body: unknown) {
    const { companies } = parseBody(AiAllowedSchema, body);
    await this.db
      .update(user)
      .set({ aiAllowed: [...new Set(companies)] })
      .where(eq(user.id, userId(request)));
  }

  @Get('me/about-you')
  @UseGuards(SignedInGuard)
  async aboutYou(@Req() request: AuthedRequest) {
    const [row] = await this.db
      .select({ aboutYou: user.aboutYou })
      .from(user)
      .where(eq(user.id, userId(request)));
    return { aboutYou: row?.aboutYou ?? '' };
  }

  @Put('me/about-you')
  @UseGuards(SignedInGuard)
  @HttpCode(204)
  async saveAboutYou(@Req() request: AuthedRequest, @Body() body: unknown) {
    const { aboutYou, before } = parseBody(AboutYouSchema, body);
    // Under the person's lock, as a suggestion is added: a save written from an older text never erases a line added
    // meanwhile. The text stays in the page's box, and a second Save replaces what is there now.
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ aboutYou: user.aboutYou })
        .from(user)
        .where(eq(user.id, userId(request)))
        .for('update');
      if (before !== undefined && row && row.aboutYou !== before) throw new ConflictException('aboutYou.changed');
      await tx
        .update(user)
        .set({ aboutYou })
        .where(eq(user.id, userId(request)));
    });
  }

  // The AI use of the person's own space; nobody else's, the admin's neither.
  @Get('spaces/:id/usage')
  @UseGuards(SignedInGuard)
  async spaceUsage(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('period') period: unknown,
  ): Promise<SpaceUsage> {
    const parsed = parseBody(UsagePeriodSchema, period);
    return this.usage.space(await this.ownSpace(request, id), parsed);
  }

  @Get('spaces/:id/about-you')
  @UseGuards(SignedInGuard)
  async spaceAboutYou(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return { aboutYou: (await this.ownSpace(request, id)).aboutYou };
  }

  @Put('spaces/:id/about-you')
  @UseGuards(SignedInGuard)
  @HttpCode(204)
  async saveSpaceAboutYou(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const { aboutYou } = parseBody(AboutYouSchema, body);
    const space = await this.ownSpace(request, id);
    await this.db.update(spaces).set({ aboutYou }).where(eq(spaces.id, space.id));
  }

  // A new space comes with its main assistant.
  @Post('spaces')
  @UseGuards(SignedInGuard)
  async createSpace(@Req() request: AuthedRequest, @Body() body: unknown): Promise<SpaceView> {
    const input = parseBody(NewSpaceSchema, body);
    const owner = userId(request);
    return this.db.transaction(async (tx) => {
      const [space] = await tx.insert(spaces).values({ userId: owner, name: input.name }).returning();
      if (!space) throw new Error('The space was not created');
      const [assistant] = await tx
        .insert(assistants)
        .values({ userId: owner, spaceId: space.id, name: input.assistantName, personality: 'warm' })
        .returning({ id: assistants.id });
      if (!assistant) throw new Error('The assistant was not created');
      const [updated] = await tx
        .update(spaces)
        .set({ mainAssistantId: assistant.id })
        .where(eq(spaces.id, space.id))
        .returning();
      return spaceView(updated ?? space);
    });
  }

  @Patch('spaces/:id')
  @UseGuards(SignedInGuard)
  async updateSpace(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<SpaceView> {
    const input = parseBody(SpaceUpdateSchema, body);
    const [row] = await this.db
      .update(spaces)
      .set(input)
      .where(and(eq(spaces.id, id), eq(spaces.userId, userId(request))))
      .returning();
    if (!row) throw new NotFoundException('spaces.gone');
    return spaceView(row);
  }

  // Deletes the space with its assistants. The last space stays.
  @Delete('spaces/:id')
  @UseGuards(SignedInGuard)
  @HttpCode(204)
  async deleteSpace(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const owner = userId(request);
    const [total] = await this.db.select({ n: count() }).from(spaces).where(eq(spaces.userId, owner));
    if ((total?.n ?? 0) <= 1) throw new BadRequestException('spaces.lastOne');
    const inside = await this.db
      .select({ id: assistants.id })
      .from(assistants)
      .innerJoin(spaces, eq(spaces.id, assistants.spaceId))
      .where(and(eq(spaces.id, id), eq(spaces.userId, owner)));
    await this.chat.closeApprovalsOf({ assistantIds: inside.map((each) => each.id) });
    // Its assistants' cards for About you go with their chats; what the person dismissed stays.
    await this.suggestions.forgetWaiting(this.db, { assistantIds: inside.map((each) => each.id) });
    // Its computers and their homes, then its shared folder, go after the rows.
    const deleted = await this.db.transaction(async (tx) => {
      const own = and(eq(spaces.id, id), eq(spaces.userId, owner));
      // The usage stays, without its links. Left to the keys, PostgreSQL clears them one by one and can find a chat gone
      // that a row still names: for a group's chat always, for an assistant's after a restore from a backup, which
      // makes the keys in another order.
      await tx
        .update(aiUsage)
        .set({ spaceId: null, assistantId: null, chatId: null })
        .where(inArray(aiUsage.spaceId, tx.select({ id: spaces.id }).from(spaces).where(own)));
      const gone = await tx.delete(spaces).where(own).returning({ id: spaces.id });
      if (gone.length > 0)
        await this.computers.recordRemovals(tx, { assistantIds: inside.map((each) => each.id), spaceIds: [id] });
      return gone;
    });
    if (deleted.length === 0) throw new NotFoundException('spaces.gone');
    await this.manual.abortDeleted();
    this.computers.removeSoon();
  }

  @Get('spaces/:id/assistants')
  @UseGuards(SignedInGuard)
  @UseInterceptors(ChatSnapshot)
  async assistants(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<AssistantView[]> {
    const space = await this.ownSpace(request, id);
    const rows = await this.db
      .select()
      .from(assistants)
      .where(eq(assistants.spaceId, space.id))
      .orderBy(asc(assistants.createdAt));
    const [activity, asking, problems] = await Promise.all([
      this.activity(rows.map((row) => row.id)),
      this.routineAsks(rows.map((row) => row.id)),
      this.computers.problems(rows.map((row) => row.id)),
    ]);
    // The main assistant heads the list.
    const views = rows.map((row) => ({
      ...assistantView(row, space.mainAssistantId, activity.get(row.id)),
      ...(problems.has(row.id) && { computerProblem: true as const }),
      ...(asking.has(row.id) && { routineAsks: true as const }),
      ...(row.computer && this.computers.on && { computerOn: true as const }),
    }));
    return [...views.filter((item) => item.isMain), ...views.filter((item) => !item.isMain)];
  }

  @Post('spaces/:id/assistants')
  @UseGuards(SignedInGuard)
  async createAssistant(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<AssistantView> {
    const space = await this.ownSpace(request, id);
    const input = parseBody(FirstAssistantSchema, body);
    const [row] = await this.db
      .insert(assistants)
      .values({ ...input, userId: userId(request), spaceId: space.id })
      .returning();
    if (!row) throw new Error('The assistant was not created');
    void this.ideas.prepare(row.userId, row.id);
    return assistantView(row, space.mainAssistantId);
  }

  @Get('assistants/:id')
  @UseGuards(SignedInGuard)
  async assistant(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<AssistantDetail> {
    const { row, space } = await this.ownAssistant(request, id);
    return assistantDetail(row, assistantView(row, space.mainAssistantId, (await this.activity([row.id])).get(row.id)));
  }

  @Get('assistants/:id/counts')
  @UseGuards(SignedInGuard)
  async counts(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<AssistantCounts> {
    const { row } = await this.ownAssistant(request, id);
    const [ofOpenWork, ofProblems] = await Promise.all([
      this.db.$count(openWork, and(eq(openWork.assistantId, row.id), eq(openWork.status, 'open'))),
      // As `needsAttention`: work that Yana paused, or whose last run failed.
      this.db.$count(
        routines,
        and(
          eq(routines.assistantId, row.id),
          eq(routines.kind, 'work'),
          sql`(${routines.autoPaused} or jsonb_array_length(${routines.causes}) > 0)`,
        ),
      ),
    ]);
    return { openWork: ofOpenWork, routineProblems: ofProblems };
  }

  // Changes the assistant's settings that are sent; the others stay. Null for the models, the effort level and the
  // voice: the server's default. A photo is shown instead of the kite; null brings the kite back.
  @Patch('assistants/:id')
  @UseGuards(SignedInGuard)
  async updateAssistant(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<AssistantView> {
    const { row, space } = await this.ownAssistant(request, id);
    const input = parseBody(AssistantUpdateSchema, body);
    if (input.model) await this.ai.requireModel(input.model, 'models');
    if (input.backgroundModel) await this.ai.requireModel(input.backgroundModel, 'models');
    if (input.voice) await this.ai.requireVoice(input.voice);
    if (input.chatSearch === 'semantic' && !(await this.search.embeddingModel()))
      throw new BadRequestException('assistants.semanticNeedsModel');
    if (input.computerSize) {
      const choice = (await this.serverSettings.computerSizes()).sizes.find((each) => each.size === input.computerSize);
      if (!choice) throw new BadRequestException('assistants.sizeNotOffered');
      if (!choice.fits) throw new BadRequestException('assistants.sizeDoesNotFit');
    }
    if (input.effortLevel) {
      const { highestLevel } = await this.serverSettings.effort();
      if (EFFORT_LEVELS.indexOf(input.effortLevel) > EFFORT_LEVELS.indexOf(highestLevel))
        throw new BadRequestException(
          highestLevel === 'quick' ? 'assistants.effortUpToQuick' : 'assistants.effortUpToBalanced',
        );
    }
    // Nothing sent: nothing to write.
    const [updated] = Object.values(input).some((value) => value !== undefined)
      ? await this.db.update(assistants).set(input).where(eq(assistants.id, row.id)).returning()
      : [row];
    if (!updated) throw new NotFoundException('assistants.gone');
    if (updated.instructions !== row.instructions) void this.ideas.prepare(row.userId, row.id);
    // Turned off: the files that waited to be described are not.
    if (input.describeFiles === false) await this.describer.cancel(row.id);
    if (input.chatSearch === 'semantic') await this.search.scheduleAll(row.id);
    // Turned off: its computer stops; its home stays. The minute's check stops it if the service is away now.
    if (input.computer === false) await this.computers.stop(row.id).catch(() => {});
    return assistantView(updated, space.mainAssistantId, (await this.activity([row.id])).get(row.id));
  }

  @Post('assistants/:id/main')
  @UseGuards(SignedInGuard)
  @HttpCode(204)
  async makeMain(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const { row } = await this.ownAssistant(request, id);
    await this.db.update(spaces).set({ mainAssistantId: row.id }).where(eq(spaces.id, row.spaceId));
  }

  // The main assistant stays; make another one main first.
  @Delete('assistants/:id')
  @UseGuards(SignedInGuard)
  @HttpCode(204)
  async deleteAssistant(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const { row, space } = await this.ownAssistant(request, id);
    if (space.mainAssistantId === row.id) throw new BadRequestException('assistants.mainFirst');
    // Its replies that wait for an approval are woken and end first.
    await this.chat.closeApprovalsOf({ assistantIds: [row.id] });
    // Its cards for About you go with its chat; what the person dismissed stays, so that it is not suggested again.
    await this.suggestions.forgetWaiting(this.db, { assistantIds: [row.id] });
    // Its computer and home go after the row.
    await this.db.transaction(async (tx) => {
      await tx.delete(assistants).where(eq(assistants.id, row.id));
      await this.computers.recordRemovals(tx, { assistantIds: [row.id] });
    });
    await this.manual.abortDeleted();
    this.computers.removeSoon();
  }

  // The assistants with a routine whose card waits for the person.
  private async routineAsks(assistantIds: string[]): Promise<Set<string | null>> {
    if (assistantIds.length === 0) return new Set();
    const rows = await this.db
      .selectDistinct({ id: chats.assistantId })
      .from(approvals)
      .innerJoin(messages, eq(messages.id, approvals.messageId))
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(
        and(
          eq(approvals.state, 'waiting'),
          inArray(chats.assistantId, assistantIds),
          sql`${messages.routine}->>'kind' = 'asks'`,
        ),
      );
    return new Set(rows.map((row) => row.id));
  }

  // The chat of each assistant, its newest reply and what the person has seen there.
  private async activity(assistantIds: string[]): Promise<Map<string, Activity>> {
    const found = new Map<string, Activity>();
    if (assistantIds.length === 0) return found;
    const rows = await this.db
      .select({
        assistantId: chats.assistantId,
        chatId: chats.id,
        readSeq: chats.readSeq,
        readAttempt: chats.readAttempt,
        routineSeq: chats.routineSeq,
        readRoutineSeq: chats.readRoutineSeq,
        deletedThrough: chats.deletedThrough,
      })
      .from(chats)
      .where(inArray(chats.assistantId, assistantIds));
    if (rows.length === 0) return found;
    const newest = await this.db
      .selectDistinctOn([messages.chatId], {
        chatId: messages.chatId,
        id: messages.id,
        seq: messages.seq,
        attempt: messages.attempt,
        status: messages.status,
        // A call of the streaming reply waits for the person's approval.
        needsYou: sql<boolean>`(${messages.status} = 'streaming' and exists (select 1 from jsonb_array_elements(${messages.tools}) call where call->>'status' = 'waiting'))`,
      })
      .from(messages)
      .where(
        and(
          inArray(
            messages.chatId,
            rows.map((row) => row.chatId),
          ),
          eq(messages.role, 'assistant'),
          isNull(messages.routine),
        ),
      )
      .orderBy(messages.chatId, desc(messages.seq));
    const byChat = new Map(
      newest.map(({ chatId, needsYou, ...reply }) => [
        chatId,
        { ...reply, ...(needsYou && { needsYou }) } as ReplyMark,
      ]),
    );
    const last = await lastMessages(
      this.db,
      rows.map((row) => row.chatId),
    );
    for (const row of rows)
      if (row.assistantId)
        found.set(row.assistantId, {
          chatId: row.chatId,
          ...(row.deletedThrough > 0 && { deletedThrough: row.deletedThrough }),
          newest: byChat.get(row.chatId) ?? null,
          ...(last.has(row.chatId) && { last: last.get(row.chatId) }),
          ...(row.routineSeq > row.deletedThrough && { routineSeq: row.routineSeq }),
          read: {
            seq: row.readSeq,
            attempt: row.readAttempt,
            ...(row.readRoutineSeq && { routineSeq: row.readRoutineSeq }),
          },
        });
    return found;
  }

  private async ownSpace(request: AuthedRequest, id: string): Promise<SpaceRow> {
    const [space] = await this.db
      .select()
      .from(spaces)
      .where(and(eq(spaces.id, id), eq(spaces.userId, userId(request))));
    if (!space) throw new NotFoundException('spaces.gone');
    return space;
  }

  private async ownAssistant(request: AuthedRequest, id: string) {
    const [found] = await this.db
      .select({ row: assistants, space: spaces })
      .from(assistants)
      .innerJoin(spaces, eq(spaces.id, assistants.spaceId))
      .where(and(eq(assistants.id, id), eq(assistants.userId, userId(request))));
    if (!found) throw new NotFoundException('assistants.gone');
    return found;
  }
}
