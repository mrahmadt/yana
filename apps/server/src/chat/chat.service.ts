import { randomUUID } from 'node:crypto';
import {
  AiError,
  type ChatTool,
  type ChatTurn,
  deniedResult,
  type ImageRef,
  imageTokens,
  type PdfRef,
  type SavedStep,
} from '@app/ai';
import type {
  AboutYouDecision,
  ApprovalDecision,
  BackgroundState,
  ChatMessage,
  ChatView,
  EffortLevel,
  FileView,
  MemorySettings,
  MessageFile,
  MessageQuote,
  ModelRef,
  Personality,
  PluginSuggestionStates,
  ReadMark,
  RoutineMessage,
  SkillSuggestionState,
  SkillSuggestionStates,
  SummaryMark,
  ToolCall,
  VaultUse,
} from '@app/contracts';
import {
  askedIn,
  GROUP_REPLIES_MAX,
  isUnreadable,
  teamLabels as labelsOf,
  MESSAGE_IMAGES_MAX,
  QUOTE_MAX,
  type QuestionAnswer,
  questionProblems,
  type ServerQuestion,
  withBackgroundState,
} from '@app/contracts';
import { type Said, say, untranslated } from '@app/text';
import {
  type BeforeApplicationShutdown,
  HttpException,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
  ne,
  notExists,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { alias } from 'drizzle-orm/pg-core';
import type pg from 'pg';
import { LATER as ABOUT_YOU_LATER, AboutYouSuggestions, withDecisions } from '../about-you/suggestions';
import { AiService } from '../ai/ai.service';
import { AskWork, directText, type Handoff, mentionOf, type TeamMember, teamLabels } from '../asks/ask';
import { BackgroundAsks, type BackgroundEnd, type BackgroundRow } from '../asks/background';
import { ComputersService } from '../computers/computers.service';
import { ComputerJobs, type JobEnd, type JobRow } from '../computers/jobs';
import type { Config } from '../config';
import { type Db, schema } from '../db';
import {
  approvals,
  assistantPluginAccounts,
  assistants,
  backgroundAsks,
  chatSummaries,
  chats,
  computerJobs,
  fileReads,
  files,
  groupMembers,
  groups,
  ideas,
  messageFiles,
  messages,
  pluginAccounts,
  plugins,
  pluginToolRules,
  pluginTools,
  pluginViews,
  routineRuns,
  type StoredRecall,
  savedReplies,
  screenPictures,
  serverSettings,
  spaces,
  user,
  vaultPayLimits,
  videoJobs,
  writerId,
} from '../db/schema';
import { BadRequestException, ConflictException, InternalServerErrorException, NotFoundException } from '../errors';
import { ComputerUseService } from '../files/computer-use';
import { DescribeService } from '../files/describe';
import { type FileOwner, FilesService, type Reader, shownName } from '../files/files.service';
import { type Fact, FactsService, factLine, type LearnJob } from '../memory/facts';
import { MemoryService } from '../memory/memory.service';
import { charsOf, NOTES_MAX_CHARS } from '../memory/notes';
import { looksLikeSecret } from '../memory/secret-like';
import { OPEN_WORK_MIN_WINDOW, OpenWorkService, shortId } from '../open-work/open-work.service';
import { openWorkTools } from '../open-work/tools';
import { PhonesService } from '../phones/phones.service';
import { LocationAsks, locationTool } from '../places/location-asks';
import { PlacesService } from '../places/places.service';
import { placesTools } from '../places/tools';
import { AccountNotices } from '../plugins/account-notices';
import { HELD_QUESTION_MS } from '../plugins/mcp';
import { PluginsService } from '../plugins/plugins.service';
import { ProgramsService } from '../plugins/programs.service';
import type { ServerAsks } from '../plugins/questions';
import { chooseServerTools, type ServerChoice, serverRunTools } from '../plugins/server-tools';
import { copySkillFiles } from '../plugins/skill-copy';
import { SkillSuggestions, skillLater } from '../plugins/skill-suggestions';
import {
  computerOfferTool,
  loadSkillTool,
  type NoComputer,
  type SkillList,
  skillsBlock,
  skillsThatFit,
} from '../plugins/skills';
import { PluginSuggestions, suggestedLater } from '../plugins/suggestions';
import { kindOf, noteError } from '../quiet-errors';
import { RoutinesService } from '../routines/routines.service';
import { pattern } from '../routines/schedule';
import { outsideCall, routineTool } from '../routines/tool';
import { ServerSettingsService } from '../settings/server-settings.service';
import { SettingsStore } from '../settings/settings-store';
import { CONFIG, DB } from '../tokens';
import { VaultPaymentsService } from '../vault/payments';
import { allowKey, asksCode, CODE_ON_COMPUTER, hidden, takesCode, VaultTools } from '../vault/tools';
import { type VideoEnd, VideoJobs, type VideoRow } from '../videos/jobs';
import {
  cutAtLeast,
  documentsSent,
  exchangesOf,
  fileBlock,
  fileReference,
  IMAGES_IN_VIEW,
  inView,
  keptPicture,
  type Occurrence,
  PDF_BYTES_IN_VIEW,
  PDF_PAGES_READ,
  PDFS_IN_VIEW,
  pdfCost,
  pdfLine,
  pdfResult,
  photoLine,
  photoResult,
  pictureNotShown,
  pictureType,
  QUIET_MS,
  SCREENS_IN_VIEW,
  unreadReference,
  withFile,
} from './attachments';
import { ChatSearch, type SearchScope } from './chat-search';
import { computerTools, REPEATS_BY_RESULT, tookLine } from './computer-tools';
import { cutOutput } from './cut-output';
import {
  cancelReply,
  enqueueReply,
  inWorkflow,
  isDurableError,
  isFirstRun,
  isMissingWorkflow,
  launchDurable,
  patched,
  replyWorkflowId,
  savedOnce,
  savedStep,
  setReplyRunner,
  shutdownDurable,
  startReply,
  sweepEnded,
  waitApproval,
  wakeApproval,
  wakeJob,
  withSkillContext,
  workflowState,
  workWorkflowId,
} from './durable';
import { ChatEvents } from './events';
import { type FileBytes, loadFile, notCarried, partOf, wantPages } from './file-content';
import { cannotSee, fileTools, fileWriteTool, noToolImages, pagePicture } from './file-tools';
import { askedBy, askMemberTool, type GroupReply, groupQueue, groupRoom, type SavedTurn } from './group-asks';
import { imageTool } from './image-tool';
import {
  aboutYouGuide,
  actedNote,
  answersNotice,
  askedInGroup,
  connectedGuide,
  conversationOf,
  dayOf,
  FORMER_MEMBER,
  fitConversation,
  givenInGroup,
  instructionsFor,
  joinedInGroup,
  MEMORY_GUIDE,
  type OpenWorkLine,
  openWorkBlock,
  openWorkGuide,
  pluginsGuide,
  quotedInGroup,
  recallBlock,
  recallThatFits,
  routineInGroup,
  saidInGroup,
  skillsGuide,
  spokenNote,
  stampOf,
  uncertainNote,
  webReferences,
} from './instructions';
import { messageEvent, messageView } from './message-view';
import { releaseFailure } from './plugin-release';
import { practiceTools } from './practice-tool';
import { RequiredSkills } from './required-skills';
import { allowsAction, CHECK_MESSAGES, checkRequest, wroteOf } from './safety-check';
import { chosenIn, SELECTOR_HISTORY, selectorRequest } from './selector';
import {
  GO_ON,
  HOPEFUL,
  multiplierOf,
  newestLines,
  outputShare,
  PER_MESSAGE,
  pagesOf,
  rawTokens,
  roomOf,
  summaryBudget,
  TOO_LONG,
  UNCALIBRATED,
  windowFor,
} from './size';
import { type SummaryJob, SummaryService } from './summary';
import {
  type AskedCall,
  addSource,
  modelTools,
  onlyPerson,
  pendingLine,
  pluginOf,
  type RunTool,
  type ToolOutcome,
  toolFailed,
  toolLine,
  toolsTextOf,
  wholeOf,
} from './tools';
import { videoTool } from './video-tool';
import { AllowedAddresses, addressesIn } from './web-addresses';
import { SEARCHED, searchLine, webTools } from './web-tools';

// A chat as its replies read it: `assistantId` is the assistant whose turn it is, a private chat's own or, in a
// group, the member that answers.
type ChatRow = Omit<typeof chats.$inferSelect, 'assistantId'> & { assistantId: string };
// A chat as it is saved: a private chat has its assistant, a group's chat its group.
type SavedChat = typeof chats.$inferSelect;
// A saved chat as its replies read it; null for a group's chat when no member is given.
const turnOf = (chat: SavedChat, member?: string | null): ChatRow | null => {
  const assistantId = chat.assistantId ?? member;
  return assistantId ? { ...chat, assistantId } : null;
};
// A job or a video, by the reply that started it.
type Started = { userId: string; assistantId: string; replyId: string };
// Whose files a chat's replies read: the assistant's own, or in a group's chat the group's (never a member's own).
const filesOf = (chat: { assistantId: string | null; groupId: string | null }): FileOwner =>
  // A chat is of a group or of an assistant.
  chat.groupId ? { groupId: chat.groupId } : { assistantId: chat.assistantId as string };
const NO_MEMBERS = 'chat.noMembers';
// How a reply began, for the message that answers it: one line.
const excerpt = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > QUOTE_MAX ? `${line.slice(0, QUOTE_MAX - 1)}…` : line;
};
type MessageRow = typeof messages.$inferSelect;
type FileRow = typeof files.$inferSelect;
type Model = { ref: ModelRef; window: number; maxOutput: number | null };

const MEMORY_CHANGED = 'chat.memoryChanged';

// A reply that is being written. It is in `runs` before its row says `streaming`, with `attempt` 0 until the row is
// written. `ended` is set once, by whatever ends it first.
type Run = {
  id: string;
  seq: number;
  attempt: number;
  chatId: string;
  // Whose reply it is; in a group's chat (`groupId`), the member that answers.
  assistantId: string;
  groupId: string | null;
  userId: string;
  model: Model;
  text: string;
  // Its tool calls as the page shows them, and what each tool did once it has run.
  tools: ToolCall[];
  outcomes: Map<string, ToolOutcome & { name: string }>;
  // The tools that are running, which the end of the reply waits for.
  running: Set<Promise<unknown>>;
  // The asks that run, by the id of their line, which Answer now leaves out; and the lines whose ask Answer now left
  // out before it began (a call that waits for the one before it).
  asking: Map<string, () => void>;
  leaving: Set<string>;
  controller: AbortController;
  ended: Promise<ChatMessage | null> | null;
  // With Advanced memory: what learning after the reply needs.
  learn?: LearnJob;
  // Ended before its saved steps were replayed (Advanced memory turned off during recovery): see `endUnsaved`.
  endsUnsaved?: boolean;
  // Whether a tool has begun to run: after that, a refused request is not sent again.
  toolStarted: boolean;
  // What the person asked another assistant with "@Name", and what came back: asked once, before the model runs.
  direct?: { label: string; task: string; outcome: ToolOutcome };
  outsideRead?: boolean;
  // For the checks before calls (see `beforeCall`), made again in the same order by a recovered reply: whether the
  // task read outside material before this reply (an earlier reply of it, an attachment); the first step after an
  // outside call ran; the tools the person chose "Always allow" for in this reply.
  outsideBefore?: () => boolean;
  outsideFrom?: number;
  alwaysTools?: Set<string>;
  // The DBOS workflow that writes this try.
  workflowId: string;
  // The pages the AI's own search cited; whether the effort limits ended it, and the steps to go on from.
  sources: { title: string; url: string }[];
  paused: SavedStep[] | null;
  // Keep going: the text and steps the reply goes on from.
  from: Continuation | null;
  // The limits of the assistant's effort level.
  effort?: { turns: number; callsPerTurn: number; stuckRepeats: number; stuckFailedTurns: number };
  // What the reply chose once, as its workflow saved it.
  choices?: {
    effort: NonNullable<Run['effort']>;
    reminderAt?: string;
    // Only the IDs inherited from an earlier attempt are taken when this attempt replays.
    initialCallIds?: string[];
    ownSearch: boolean;
    fileTools?: boolean;
    // Whether the reply can write files (file_write): with a window where the guide and the tool fit.
    writeFiles?: boolean;
    // Whether it can make pictures (generate_image): the same, while a connection has a model for it.
    pictures?: boolean;
    // Whether it can make videos (generate_video): the same, while a connection has a model for it.
    videos?: boolean;
    images?: { sees: boolean; tools: boolean };
    pdf?: { message: boolean; tool: boolean };
    practice?: boolean;
    // Whether the reply suggests lines for About you (missing on a reply begun on a build without it).
    aboutYou?: boolean;
    // Whether the reply looks for and suggests plugins (missing on a reply begun on a build without it).
    suggestPlugins?: boolean;
    // Whether it can write a skill, and offer one on its own (missing on a reply begun on a build without it).
    suggestSkills?: { offers: boolean };
    // The vault's tools and rules: as About you, only with a window where they fit beside the rest.
    vault?: boolean;
    // What the person always allows this assistant with the vault's items, as the reply began (`allowKey`).
    vaultAllows?: string[];
    // The assistant's computer (computer_run): with Computer on, a server with computers, and the same window.
    computer?: boolean;
    // Why the reply has no computer (missing with one, and on a reply begun on a build without it). `off`: the person
    // turned it off, and the reply can offer to turn it on (computer_offer).
    noComputer?: NoComputer;
    // The person's saved places (places_list, place_save…): with the same window (missing on a reply begun without it).
    places?: boolean;
    // The open items as the reply read them when it started, saved so that a recovered reply sends the same instructions.
    // Missing on a reply whose model's window is below OPEN_WORK_MIN_WINDOW, or that began on a build without open work:
    // it has neither the list nor the tools.
    openWork?: { id: string; title: string; notes: string; added: string }[];
    // With Advanced memory: the facts recalled for the person's newest words when the reply started; learning after the
    // reply gets them all. Missing in Basic or Off, or on a reply begun on a build that sent them in one request only.
    recalled?: Fact[];
    // The space's other assistants that the main assistant can ask, as the reply read them when it started: "@Name"
    // with any window, the list and the tool only with OPEN_WORK_MIN_WINDOW. Missing for any other assistant, a space
    // of one, or a reply begun on a build without it.
    team?: TeamMember[];
    // The skills listed in the instructions, as the reply read them when it started (within their share of the window),
    // with the window of OPEN_WORK_MIN_WINDOW. Missing with none, or on a reply begun on a build without skills.
    skills?: SkillList;
    // The server tools offered, as the reply chose them when it started (with the window of OPEN_WORK_MIN_WINDOW).
    // Missing with none, or on a reply begun on a build without them.
    servers?: ServerChoice[];
    // In a group: the reply's place among those to the person's message, as it was when the reply started.
    turn?: SavedTurn;
  };
  // Closes the connections to servers that the reply's calls opened.
  closeServers?: () => Promise<void>;
  // Requests for approval made so far, in order (the same order when a recovered reply makes them again); the tools
  // the person did not allow, refused by code for the rest of the reply; and whether the reply ends after this step,
  // with no other model call (Stop, or a request that no one answered).
  approvalSeq: number;
  deniedTools: Set<string>;
  stopNow: boolean;
  // Whether its calls are checked before they run, and have ids of their own (a workflow that began on a build
  // without this counts its calls inside their steps, with the provider's ids, and keeps its steps as they were saved).
  checked: boolean;
  // How its request was counted, for the summary of the chat that may follow.
  summary?: SummaryJob;
  // It ended because the provider refused it as too long.
  tooLong?: boolean;
  // Whether an answer that is cut at its length limit goes on, and whether its last model call ended there.
  goesOn?: boolean;
  cut?: boolean;
  // It ended at a step boundary for the person's messages to join its task: what it did, for the reply that goes on.
  handoff: SavedStep[] | null;
  // Whether it asks at its step boundaries for messages that wait (a workflow that began on a build without this
  // does not, and keeps its steps as they were saved).
  boundaries: boolean;
  // The reply whose task it took on, when the person's messages joined that one.
  continues: string | null;
  // Which attached files stay in view for this reply and which leave, as its workflow saved it; and their content as
  // the first request read it, which a smaller try of the same request reuses (a file deleted meanwhile included).
  files?: { kept: string[]; leaving: string[] };
  fileContents?: Map<string, string>;
  // The pictures among them, as references; and their bytes once read, for this reply only.
  fileImages?: Map<string, ImageRef>;
  fileBytes: FileBytes;
  // Whether its model sees pictures, and whether its route takes one in a tool's result, as it chose them; and the
  // same for a PDF as itself, in a message and in a tool's result. The PDFs among the files in view, and the pictures
  // of PDF pages that reads gave, as references.
  images?: { sees: boolean; tools: boolean };
  pdf?: { message: boolean; tool: boolean };
  fileDocuments?: Map<string, PdfRef>;
  filePages?: Map<string, ImageRef[]>;
  // The parts of files' text that its request carries, by their text: what a saved request keeps in their place.
  blocks?: Map<string, Block>;
  // The occurrences whose pictures its request carried, to leave the view when the request is refused for its size.
  pictured?: string[];
  // The assistant's name, for the line when its model refuses pictures.
  assistantName?: string;
  // Whether a file that the reply answers goes only in part, as its first request decided.
  filePartial?: boolean;
  // Whether its workflow takes the step of the files (false for a workflow that began on a build without it).
  fileStep?: boolean;
  // The addresses that the chat's saved messages let a page read open, read at the reply's first page read.
  addresses?: Promise<AllowedAddresses>;
};

// What a reply that stopped at its effort limit goes on from: its text and its finished steps.
// `model`: the model it stopped on, which goes on with it; `pausedAt`: Keep going is offered for KEEP_FOR after it.
type Continuation = {
  text: string;
  steps: SavedStep[];
  tools: ToolCall[];
  sources: { title: string; url: string }[];
  model?: ModelRef;
  pausedAt?: string;
};
const KEEP_FOR = 7 * 24 * 3_600_000;
const LEARN_WAIT_MS = 15_000;
// What a continuation keeps: its newest steps, each call's result cut to a size, and no private search results.
const KEPT_STEPS = 12;
const KEPT_OUTPUT = 20_000;
const keptSteps = (steps: SavedStep[]): SavedStep[] =>
  steps.slice(-KEPT_STEPS).map((step) => ({
    text: step.text,
    calls: step.calls.map((call) => {
      if (call.name === 'memory_search')
        return { ...call, output: { note: 'Left out; search memory again if needed.' } };
      if (call.name === 'chat_search')
        return { ...call, output: { note: 'Left out; search this chat again if needed.' } };
      // A part of a file is kept as where it is, and read again when the steps are sent: a file deleted meanwhile is
      // then not sent.
      const outcome = call.output as
        | (ToolOutcome & { output?: { id?: unknown; name?: unknown; start?: unknown; end?: unknown; image?: unknown } })
        | null;
      const read = outcome?.output;
      if (call.name === 'file_read' && typeof read?.id === 'string')
        return {
          ...call,
          output: {
            fileRead:
              read.image === true
                ? { fileId: read.id, name: read.name, start: 0, end: 0, image: true }
                : outcome?.document
                  ? { fileId: read.id, name: read.name, start: 0, end: 0, form: 'pdf' }
                  : {
                      fileId: read.id,
                      name: read.name,
                      start: read.start,
                      end: read.end,
                      // Pictures of a PDF's pages: which pages.
                      ...(outcome?.images?.length && { pictures: outcome.images.map((image) => image.page) }),
                    },
          },
        };
      // The keys of a line are for the page only.
      const text = JSON.stringify(call.output ?? null, (name, value) =>
        name === 'summaryKey' || name === 'summaryValues' ? undefined : value,
      );
      return text.length > KEPT_OUTPUT ? { ...call, output: { cut: text.slice(0, KEPT_OUTPUT) } } : call;
    }),
  }));
const KEEP_GOING = 'Go on with the task from where you stopped.';
// The line of what the person asked another assistant with "@Name".
const DIRECT_CALL = 'ask-direct';
const WEB_ACTIONS = { search: SEARCHED, openPage: 'Opened a page', findInPage: 'Searched within a page' };
const LAST_LINE =
  'This is your last step for now: answer with what you have found, say what is left to do, and that the person can press Keep going.';
// The patch of the reply workflow that adds the step boundaries where the person's messages join.
const JOIN_PATCH = 'join-boundary';
// The patch that adds the step that decides which attached files are in view.
const FILES_PATCH = 'files-in-view';
// The patch that checks each call before it runs, outside its saved step (approvals, the limit of calls in one step),
// and gives each call an id of its own in the reply.
const CALLS_PATCH = 'calls-checked';
// The patch that lets an answer that was cut at its length limit go on: each asking is a step.
const GO_ON_PATCH = 'go-on';
const LEFT_OUT = '(left out to fit the window)';

// Where a part of a file's text in a request is, and what takes its place when the file was deleted.
type Block = { fileId: string; name: string; start: number; end: number; gone: string };

// What one request of a reply holds, and what it is counted as.
type Built = Awaited<ReturnType<ChatService['kept']>>;

// How many of a chat's newest messages a page is given, and how many earlier ones each Show earlier messages adds.
// A page draws all it is given before the person can write, so it opens with few.
const SHOWN_MESSAGES = 50;
const EARLIER_MESSAGES = 100;
// How often ended replies' workflows are deleted.
const SWEEP_MS = 30_000;
const EXPIRE_MS = 3_600_000;
// The conversation is read back from the newest message in pages of this many, until its room is full.
const HISTORY_PAGE = 200;
// Room kept in the first call for what the reply's tools give back; later calls are fitted again with what they gave.
const TOOL_ROOM = 1000;
// The text of a reply in progress is written to its row when a piece arrives this long after the last write.
const CHECKPOINT_MS = 1000;

const NO_MODEL = 'chat.noModel';
const STILL_REPLYING = 'chat.stillReplying';
const NOT_RETRYABLE = 'chat.cannotRetry';
const NOT_CONTINUABLE = 'chat.cannotGoOn';
const MODEL_GONE = 'chat.modelGone';
const INTERRUPTED = say('chat.interrupted');
const UPDATED = say('chat.updated');
const EMPTY_REPLY = 'The AI returned an empty reply.';
const UNEXPECTED = say('chat.unexpected');
const CUT_SHORT = toolLine('toolLines.cutShort');
const tooLong = (model: string) => say('chat.tooLong', { model });
// Why a reply failed, as its row keeps it: the English, and its key and values for a common reason.
const reason = (said: Said | string | null) => {
  const { message, textKey, textValues } = typeof said === 'string' ? untranslated(said) : (said ?? { message: null });
  return { error: message, errorKey: textKey ?? null, errorValues: textValues ?? null };
};
// The same of an error that was thrown. The provider's HTTP status is kept with the values, for the debug report.
const thrown = (error: AiError | HttpException): Said =>
  error instanceof AiError
    ? {
        ...error.said,
        ...(error.status !== undefined && { textValues: { ...error.said.textValues, status: error.status } }),
      }
    : { ...(error.getResponse() as object), message: error.message };
// The same once the reply has worked: what it did is there, and trying it again would end the same way.
const taskTooLong = (model: string) =>
  `This task got too long for ${model}. What it did so far is kept. Ask for a smaller part of it, or choose a model with a larger context window.`;
// What the instructions, the tools and the reply's first steps take, at most, before a file is counted.
const FIXED_ALLOWANCE = 8000;
// A long file goes in part, and the model's server refuses the tools that read the rest.
const TOOLS_NEEDED =
  'This file is longer than the model can read at once, and this model cannot read the rest with tools. Attach a shorter part, or choose another model.';
// The least of a long file that goes with a message; a model that cannot hold this much refuses the file.
const LONG_START = 2000;
const cannotReadPdfs = (name: string, inReply: boolean) =>
  inReply
    ? `${name}'s current model can't open PDFs from Files inside a reply. Try again: it will read them by pages.`
    : `${name}'s current model can't read PDFs as they are. Try again: it will get their text.`;
const cannotSeePictures = (name: string) => `${name}'s current model can't see pictures.`;
const cannotOpenPictures = (name: string) =>
  `${name}'s current model can't open pictures from Files inside a reply. Try again: it will be told in words.`;
const messageTooLong = (model: string) =>
  `This message is too long for ${model}. Shorten it, or choose a model with a larger context window.`;
// The most calls of the model in one reply, its tool calls between them.
const MAX_STEPS = 6;

const view = messageView;

// The calls that had not ended when their reply did, as failed.
// A card that still waited ended with its reply: the reply was stopped.
const withEnded = (tools: ToolCall[]): ToolCall[] =>
  tools.map((call) =>
    call.status === 'waiting' && call.approval
      ? {
          ...call,
          status: 'failed',
          summary: NOT_ALLOWED.stop.line(),
          approval: { ...call.approval, decision: 'stopped' },
        }
      : call.status === 'running' || call.status === 'waiting'
        ? {
            ...call,
            status: 'failed',
            ...CUT_SHORT,
            // The pending line alone cannot establish whether a write ran before the interruption.
            ...(call.status === 'running' &&
              call.plugin?.skipped && { plugin: { ...call.plugin, skipped: undefined } }),
          }
        : call,
  );

// The same line for the live page and the saved reply, even if the reply stopped as the result arrived.
const withOutcome = (call: ToolCall, outcome: ToolOutcome): ToolCall => ({
  id: call.id,
  name: call.name,
  offset: call.offset,
  status: outcome.status,
  summary: outcome.summary,
  ...(outcome.summaryKey && { summaryKey: outcome.summaryKey, summaryValues: outcome.summaryValues }),
  ...((outcome.plugin || call.plugin) && { plugin: outcome.plugin ?? call.plugin }),
  ...(outcome.links?.length && { links: outcome.links }),
  ...(outcome.query && { query: outcome.query }),
  ...(outcome.queries && { queries: outcome.queries }),
  ...(outcome.file && { file: outcome.file }),
  ...(call.approval && { approval: call.approval }),
  ...(outcome.reminder && { reminder: outcome.reminder }),
  ...(outcome.proposal && { proposal: outcome.proposal }),
  ...(outcome.aboutYou && { aboutYou: outcome.aboutYou }),
  ...(outcome.pluginSuggestion && { pluginSuggestion: outcome.pluginSuggestion }),
  ...(outcome.skillSuggestion && { skillSuggestion: outcome.skillSuggestion }),
  ...(outcome.computer && { computer: outcome.computer }),
  ...(outcome.computerFile && { computerFile: outcome.computerFile }),
  ...(outcome.computerOffer && { computerOffer: outcome.computerOffer }),
  ...(outcome.computerNote && { computerNote: outcome.computerNote }),
  ...(outcome.screenPicture && { screenPicture: outcome.screenPicture }),
  ...(outcome.pluginView && { pluginView: outcome.pluginView }),
  ...(outcome.video && { video: outcome.video }),
  ...(outcome.ask && { ask: outcome.ask }),
});

// What a request for approval waits, unless the server says less (the tests); and what the model and the card say of a
// call that was not allowed, by who answered.
const APPROVAL_WAIT_MS = 7 * 24 * 3_600_000;
const NOT_ALLOWED = {
  person: { reason: 'The person chose Deny.', line: (action: string) => `Not allowed: ${action}` },
  message: {
    reason: 'The person wrote a new message instead of answering.',
    line: () => 'Not allowed: you wrote instead of answering',
  },
  expired: { reason: 'No answer within 7 days.', line: () => 'Not allowed: no answer within 7 days' },
  stop: { reason: 'The reply was stopped.', line: () => 'Not allowed: the reply was stopped' },
  deleted: { reason: 'The reply was stopped.', line: () => 'Not allowed: the reply was stopped' },
  earlier: {
    reason: 'The person did not allow this earlier in this reply.',
    line: (action: string) => `Not allowed: ${action}`,
  },
} as const;
// Why there is no code, on a card that asks for one.
const NO_CODE = {
  person: 'The person chose Not now on the card for the code, so nothing was typed.',
  earlier: 'The person chose Not now for a code earlier in this reply.',
  message: NOT_ALLOWED.message.reason,
} as const;
// Why a place was not added, on a card that asks for one.
const NO_PLACE = {
  person: 'The person chose Not now on the card for the place, so it was not added.',
  earlier: 'The person chose Not now for a place earlier in this reply.',
} as const;
// The same for a Needs you that the person did not do: Skip, a new message, no answer, Stop.
const SKIPPED = {
  person: { reason: 'The person chose Skip.', line: (why: string) => `Skipped: ${why}` },
  message: { reason: 'The person wrote a new message instead.', line: () => 'Skipped: you wrote instead' },
  expired: { reason: 'No answer within 7 days.', line: () => 'Skipped: no answer within 7 days' },
  stop: { reason: 'The reply was stopped.', line: () => 'Skipped: the reply was stopped' },
  deleted: { reason: 'The reply was stopped.', line: () => 'Skipped: the reply was stopped' },
  earlier: { reason: 'The person skipped this earlier in this reply.', line: () => 'Skipped earlier in this reply' },
} as const;
const cutLine = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const skippedResult = (reason: string, wrote: boolean) => ({
  skipped: true,
  reason,
  note: wrote
    ? 'The person did not do this step; they wrote a new message instead. Answer that message.'
    : 'The person did not do this step. Do not ask again in this reply: go on without it if you can, or say plainly what is still needed.',
});
// How an answered request was decided, for its card.
const decisionOf = (row: { state: string; how: string | null; always?: boolean } | undefined): ApprovalDecision =>
  row?.state === 'allowed'
    ? row.always
      ? 'always'
      : 'allowed'
    : row?.how === 'person'
      ? 'denied'
      : row?.how === 'message'
        ? 'replaced'
        : row?.how === 'stop' || row?.how === 'deleted'
          ? 'stopped'
          : 'expired';
const ALREADY_ANSWERED = 'chat.requestAnswered';
const NO_LONGER_WAITING = 'chat.noLongerWaiting';

// The addresses that a call of a reply lets a page read open: what a search on the engines returned, and the page
// that a read ended at. Only from a call that ended as done: a refused or failed one has none to give.
const openable = (call: { name: string; status: string; links?: { url: string }[] }): string[] =>
  (call.name === 'web_search' || call.name === 'web_fetch') && call.status === 'done'
    ? (call.links ?? []).map((link) => link.url)
    : [];
// For the database: a text that may hold a web address, written out or as a dot between two characters.
const MAY_HOLD_ADDRESS = '(://|[^[:space:]]\\.[^[:space:]])';

// Choosing who answers a group's message: how long the choice may take before the member that answered last answers,
// and its output, with room for a model that thinks first.
const SELECT_MS = 6000;
const SELECT_OUTPUT_TOKENS = 800;
// PostgreSQL's code for a row that breaks a unique index, here the one reply in progress of a chat.
const isUniqueViolation = (error: unknown) => kindOf(error) === '23505';
// Two transitions of one chat at once, as Send and Keep going from two tabs: one is refused as still replying.
const isDeadlock = (error: unknown) => kindOf(error) === '40P01';

// The chats of the signed-in person: every query is limited to their own rows. A reply is written by this process,
// apart from any request, so it goes on when the page closes. A `streaming` row is true only while its run is in
// `runs`; one without a run was cut off, and is ended as failed the next time its chat is used.
// What the main assistant reads of a background ask on its line, by its state.
const BACKGROUND_STATES: Record<BackgroundState, string> = {
  running: 'still running; its answer comes back by itself',
  done: 'it has answered; its answer came in a notice',
  failed: 'it could not finish; a notice said why',
  stopped: 'the person stopped it; no answer will come',
};

// What the assistant reads of a background job on its line, by its state.
const JOB_STATES: Record<BackgroundState, string> = {
  running: 'still running; its result comes back by itself',
  done: 'it is done; its result came in a notice',
  failed: 'it failed or was lost; a notice said how',
  stopped: 'it was stopped; no result will come',
};
// The same of a video.
const VIDEO_STATES: Record<BackgroundState, string> = {
  running: 'still being made; it comes into the chat by itself',
  done: 'it came into the chat',
  failed: 'it could not be made',
  stopped: 'the person stopped it; it will not come',
};
// Replies in a row that ends of jobs may start: a job's end starts a reply, which may start the next job. After these,
// the assistant waits for the person's next message.
const JOB_REPLIES_MAX = 10;
// The end of a job's output that its notice keeps.
const JOB_OUTPUT = 8_000;

@Injectable()
export class ChatService implements BeforeApplicationShutdown, OnApplicationBootstrap {
  private readonly logger = new Logger('Chat');
  private readonly runs = new Map<string, Run>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(ChatEvents) private readonly events: ChatEvents,
    @Inject(MemoryService) private readonly memory: MemoryService,
    @Inject(OpenWorkService) private readonly openWork: OpenWorkService,
    @Inject(ComputersService) private readonly computers: ComputersService,
    @Inject(AboutYouSuggestions) private readonly suggestions: AboutYouSuggestions,
    @Inject(PluginSuggestions) private readonly pluginSuggestions: PluginSuggestions,
    @Inject(SkillSuggestions) private readonly skillSuggestions: SkillSuggestions,
    @Inject(FactsService) private readonly facts: FactsService,
    @Inject(SummaryService) private readonly summaries: SummaryService,
    @Inject(ChatSearch) private readonly search: ChatSearch,
    @Inject(ServerSettingsService) private readonly serverSettings: ServerSettingsService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(DescribeService) private readonly describer: DescribeService,
    @Inject(ComputerUseService) private readonly computerUse: ComputerUseService,
    @Inject(RoutinesService) private readonly routines: RoutinesService,
    @Inject(VaultTools) private readonly vault: VaultTools,
    @Inject(VaultPaymentsService) private readonly payments: VaultPaymentsService,
    @Inject(AskWork) private readonly asks: AskWork,
    @Inject(PlacesService) private readonly places: PlacesService,
    @Inject(LocationAsks) private readonly locationAsks: LocationAsks,
    @Inject(PhonesService) private readonly phones: PhonesService,
    @Inject(BackgroundAsks) private readonly background: BackgroundAsks,
    @Inject(PluginsService) private readonly plugins: PluginsService,
    @Inject(AccountNotices) private readonly accountNotices: AccountNotices,
    @Inject(ProgramsService) private readonly programs: ProgramsService,
    @Inject(ComputerJobs) private readonly jobs: ComputerJobs,
    @Inject(VideoJobs) private readonly videos: VideoJobs,
  ) {
    videos.ended = (row, end) => this.videoEnded(row, end);
    jobs.ended = (row, end) => this.jobEnded(row, end);
    background.ended = (row, end) => this.backgroundEnded(row, end);
    // What the reply that started a background ask may open, as for an ask that it waits for: an address the person
    // wrote before it, or that earlier replies found.
    background.addresses = async (replyId) => {
      const [reply] = await this.db
        .select({ chatId: messages.chatId, seq: messages.seq })
        .from(messages)
        .where(eq(messages.id, replyId));
      // Also what the starting reply's own searches found: replies give only their calls' and sources' addresses.
      return reply ? this.savedAddresses({ chatId: reply.chatId, seq: reply.seq + 1 }) : null;
    };
    setReplyRunner(
      (messageId, workflowId) => this.runWorkflow(messageId, workflowId),
      (messageId, workflowId) => this.workflowFailed(messageId, workflowId),
    );
  }

  // Set when the server is closing: replies are left to DBOS, which continues them at the next start.
  private closing = false;
  private sweeper: ReturnType<typeof setInterval> | undefined;
  private expirer: ReturnType<typeof setInterval> | undefined;

  private async expireContinuations(): Promise<void> {
    await this.db
      .update(messages)
      .set({ continuable: false, continuation: null })
      .where(
        and(
          isNotNull(messages.continuation),
          ne(messages.status, 'streaming'),
          sql`(${messages.continuation}->>'pausedAt')::timestamptz < now() - interval '7 days'`,
        ),
      );
  }

  // The chat of one of the person's assistants, made the first time it is opened, with its newest messages, or the
  // messages before `before`.
  async open(userId: string, assistantId: string, before?: number, spaceId?: string): Promise<ChatView> {
    // The web page opens the chat alongside the assistant. Check its address before creating a chat.
    const [assistant] = await this.db
      .select({ id: assistants.id })
      .from(assistants)
      .where(
        and(
          eq(assistants.id, assistantId),
          eq(assistants.userId, userId),
          spaceId === undefined ? undefined : eq(assistants.spaceId, spaceId),
        ),
      );
    if (!assistant) throw new NotFoundException('assistants.gone');
    await this.db.insert(chats).values({ userId, assistantId }).onConflictDoNothing();
    const [found] = await this.db
      .select()
      .from(chats)
      .where(and(eq(chats.assistantId, assistantId), eq(chats.userId, userId)));
    if (!found) throw new NotFoundException('chat.gone');
    return this.page(found, before);
  }

  // A group's chat, made with its group, with its newest messages, or the messages before `before`.
  async openGroup(userId: string, groupId: string, before?: number): Promise<ChatView> {
    const [found] = await this.db
      .select()
      .from(chats)
      .where(and(eq(chats.groupId, groupId), eq(chats.userId, userId)));
    if (!found) throw new NotFoundException('groups.gone');
    return this.page(found, before);
  }

  private async page(chat: SavedChat, before?: number): Promise<ChatView> {
    const { userId, assistantId } = chat;
    const activeId = await this.settleOrphan(chat);
    // One more than is shown, to know whether there are earlier ones.
    const rows = await this.db
      .select()
      .from(messages)
      .where(and(eq(messages.chatId, chat.id), before === undefined ? undefined : lt(messages.seq, before)))
      .orderBy(desc(messages.seq))
      .limit((before === undefined ? SHOWN_MESSAGES : EARLIER_MESSAGES) + 1);
    const hasEarlier = rows.length > (before === undefined ? SHOWN_MESSAGES : EARLIER_MESSAGES);
    if (hasEarlier) rows.pop();
    // Repeated deliveries can fill the newest page while a reply still waits for approval.
    // Return that one extra reply separately so the person can answer or stop it without paging.
    const [active] =
      before === undefined && hasEarlier && activeId && !rows.some((row) => row.id === activeId)
        ? await this.db
            .select()
            .from(messages)
            .where(and(eq(messages.chatId, chat.id), eq(messages.id, activeId), eq(messages.status, 'streaming')))
        : [];
    const cards = await this.files.cards(rows.filter((row) => row.role === 'user').map((row) => row.id));
    // The row of a reply in progress is behind what its run has: the page gets the run's text and calls as they are at
    // this moment, and those calls are looked up below. A file that the reply has just written is in no row yet, and
    // looked up by the rows alone its card would say that the file was removed.
    const live = new Map<string, { text: string; tools: ToolCall[] }>();
    for (const row of active ? [...rows, active] : rows) {
      const run = this.runs.get(row.id);
      if (run && row.status === 'streaming' && run.attempt === row.attempt)
        live.set(row.id, { text: run.text, tools: [...run.tools] });
    }
    // A file that a reply read or handed back, and that was deleted or changed since: its card says so.
    const tools = (active ? [...rows, active] : rows).flatMap(
      (row) => live.get(row.id)?.tools ?? (row.tools as ToolCall[]),
    );
    const named = tools.flatMap((call) => (call.file?.id ? [call.file.id] : []));
    const asNow = await this.files.asNow(named);
    const undone = assistantId ? await this.routines.undone(userId, assistantId, tools) : new Set<string>();
    const decided = await this.suggestions.decisions(userId, tools);
    const marked = (tools: ToolCall[]) =>
      withDecisions(tools, decided).map((call) =>
        call.reminder?.receiptId && undone.has(call.reminder.receiptId)
          ? { ...call, reminder: { ...call.reminder, undone: true } }
          : call.file?.id
            ? { ...call, file: asNow(call.file) }
            : call,
      );
    // Whether the chat's model sees pictures, for the notice above the message box (the first page only).
    const sight =
      before === undefined && assistantId
        ? await (async () => {
            const ref = (await this.ai.assistantModels(assistantId)).reply;
            return {
              seesImages: ref ? await this.ai.seesImages(ref) : false,
              imagesElsewhere: await this.ai.otherSeesImages(ref),
            };
          })()
        : {};
    const render = (row: MessageRow) => {
      const run = live.get(row.id);
      return run
        ? { ...view(row), text: run.text, tools: marked(run.tools) }
        : {
            ...view(row, row.role === 'user' ? (cards.get(row.id) ?? []) : undefined),
            tools: marked(row.tools as ToolCall[]),
          };
    };
    return {
      chatId: chat.id,
      ...(chat.deletedThrough > 0 && { deletedThrough: chat.deletedThrough }),
      hasEarlier,
      summary: await this.summaryMark(chat.id),
      ...sight,
      ...(active && { activeReply: render(active) }),
      messages: rows.reverse().map(render),
    };
  }

  // Saves the person's message and starts the reply to it. While a reply is being written, the message waits for it
  // instead (`reply` is null): it joins that reply's task at its next step boundary, or is answered when it ends.
  // In a group's chat the message says who answers (`turns`); `replyTo`: the reply it answers, sent with Reply.
  // Files there are the group's: they are fitted for every member, so that each can read what goes with the message.
  // `note`: spoken to the phone without the chat in view, so it answers no request for approval that waits there. `id`:
  // the message's own.
  async send(
    userId: string,
    chatId: string,
    text: string,
    fileIds: string[] = [],
    replyTo?: string,
    note?: { id?: string; spokenAt: Date },
    // The ideas of the Ideas page that this message takes up.
    ideaIds: string[] = [],
  ): Promise<{ message: ChatMessage; reply: ChatMessage | null }> {
    const saved = await this.saved(userId, chatId);
    if (replyTo && !saved.groupId)
      throw new BadRequestException(untranslated('Only a message to a group answers a reply.'));
    // In a group: who answers, the first of them now and each of the others when the one before it ends.
    const attached = await Promise.all(fileIds.map((id) => this.files.row(userId, id, filesOf(saved))));
    const forComputer = attached.some((row) => isUnreadable(row.kind));
    const turns = saved.groupId ? await this.turns(saved, saved.groupId, text, replyTo, forComputer) : null;
    const chat = turnOf(saved, turns?.speakers[0]);
    if (!chat) throw new BadRequestException(NO_MEMBERS);
    const model = await this.model(chat);
    if (attached.filter((row) => row.kind === 'image').length > MESSAGE_IMAGES_MAX)
      throw new BadRequestException('chat.tooManyPictures', { count: MESSAGE_IMAGES_MAX });
    // Decided again under the chat's lock below, so two sends at once cannot together exceed the model's room.
    const fit = attached.length > 0 ? await this.fitter(saved, chat, model, attached, text) : null;
    let plan = fit ? await fit() : [];
    // The rows of the message's files, in order, and their cards; the name is the one shown now, kept for good.
    const fileRows = (messageId: string) =>
      attached.map((row, position) => ({
        messageId,
        position,
        fileId: row.id,
        name: shownName(row),
        kind: row.kind,
        version: row.version,
        end: plan[position]?.end ?? null,
        included: plan[position]?.included ?? true,
        form: plan[position]?.form ?? null,
      }));
    const card =
      attached.length > 0
        ? attached.map((row) => ({
            id: row.id,
            name: shownName(row),
            kind: row.kind as MessageFile['kind'],
            version: row.version,
          }))
        : undefined;
    // An idea is done once its message is saved, a waiting one too: the person's own, of this assistant, still on
    // the page.
    const takeUp = async (tx: Db) => {
      if (ideaIds.length === 0 || saved.groupId) return;
      await tx
        .update(ideas)
        .set({ state: 'done', endedAt: new Date() })
        .where(
          and(
            inArray(ideas.id, ideaIds),
            eq(ideas.userId, userId),
            eq(ideas.assistantId, chat.assistantId),
            inArray(ideas.state, ['new', 'seen']),
          ),
        );
    };
    await this.settleOrphan(chat);
    const run = this.register(chat, randomUUID(), model);
    let rows: MessageRow[];
    const released: MessageRow[] = [];
    try {
      rows = await this.transact(async (tx, client) => {
        await tx.execute(sql`select id from chats where id = ${chat.id} for update`);
        if (fit) plan = await fit(tx);
        const [writing] = await tx
          .select({ id: messages.id, workflowId: messages.workflowId, assistantId: messages.assistantId })
          .from(messages)
          .where(and(eq(messages.chatId, chat.id), eq(messages.status, 'streaming')));
        if (writing) {
          // A request of that reply that waits counts as Deny: the reply goes on, and takes on this message. Only its
          // own workflow's, in this transaction, so that a later reply's request is never answered by this message.
          if (!note)
            await this.closeIn(
              client,
              and(eq(approvals.messageId, writing.id), eq(approvals.workflowId, writing.workflowId ?? '')),
              'denied',
              'message',
            );
          // In a group it joins the turn: the members it names answer after those that still wait. Those that Yana
          // chose for it too, but not the one that is writing; one that is for no one in particular adds no one.
          const joining = !turns
            ? null
            : turns.fallback
              ? []
              : turns.chosen
                ? turns.speakers.filter((id) => id !== writing.assistantId)
                : turns.speakers;
          const waiting = await tx
            .insert(messages)
            .values({
              chatId: chat.id,
              role: 'user',
              text,
              ...note,
              delivery: 'waiting',
              ...(turns &&
                joining && {
                  speakers: joining,
                  quote: turns.quote,
                  chosen: (turns.chosen && joining.length > 0) || null,
                }),
            })
            .returning();
          if (attached.length > 0 && waiting[0]) {
            await tx.insert(messageFiles).values(fileRows(waiting[0].id));
            await tx.update(files).set({ lastUsedAt: new Date(), unsent: false }).where(inArray(files.id, fileIds));
            await this.sentWith(tx, fileIds, waiting[0].id);
          }
          await takeUp(tx);
          return waiting;
        }
        // Messages that still waited, as after a reply that broke off, are answered by this reply.
        released.push(
          ...(await tx
            .update(messages)
            .set({ delivery: null })
            .where(and(eq(messages.chatId, chat.id), eq(messages.delivery, 'waiting')))
            .returning()),
        );
        const saved = await tx
          .insert(messages)
          .values([
            {
              chatId: chat.id,
              role: 'user',
              text,
              ...note,
              ...(turns && { speakers: turns.speakers, quote: turns.quote, chosen: turns.chosen || null }),
            },
            {
              id: run.id,
              chatId: chat.id,
              role: 'assistant',
              status: 'streaming',
              ...(chat.groupId && { assistantId: chat.assistantId }),
            },
          ])
          .returning();
        const person = saved.find((row) => row.role === 'user');
        if (attached.length > 0 && person) {
          await tx.insert(messageFiles).values(fileRows(person.id));
          await tx.update(files).set({ lastUsedAt: new Date(), unsent: false }).where(inArray(files.id, fileIds));
          await this.sentWith(tx, fileIds, person.id);
        }
        await takeUp(tx);
        // A new message: an earlier reply that stopped at its effort limit no longer goes on. Only once the message
        // is saved, so a Send that loses to Keep going leaves the reply going on as it is.
        await tx
          .update(messages)
          .set({ continuable: false, continuation: null })
          .where(and(eq(messages.chatId, chat.id), isNotNull(messages.continuation), ne(messages.status, 'streaming')));
        return saved;
      });
    } catch (error) {
      this.forget(run);
      if (isUniqueViolation(error) || isDeadlock(error)) throw new ConflictException(STILL_REPLYING);
      // A file that no longer fits, found under the lock, says so.
      if (error instanceof HttpException) throw error;
      // The database's error holds the message's text, so it is not passed on to be logged.
      this.logger.error(`A message could not be saved: ${noteError('chat', error)}`);
      throw new InternalServerErrorException('chat.notSaved');
    }
    // Files used now drop off an open card of unused files.
    if (attached.length > 0) await this.files.refreshUnused(userId, filesOf(chat));
    if (attached.some((row) => row.unsent)) await this.files.sent(userId, filesOf(chat));
    const message = rows.find((row) => row.role === 'user');
    const reply = rows.find((row) => row.id === run.id);
    if (message?.delivery === 'waiting') {
      this.forget(run);
      this.publish(chat, message, card);
      return { message: view(message, card), reply: null };
    }
    if (!message || !reply) {
      this.forget(run);
      throw new InternalServerErrorException('chat.notSaved');
    }
    for (const each of released) this.publish(chat, each);
    this.publish(chat, message, card);
    this.start(run, chat, reply);
    return { message: view(message, card), reply: view(reply) };
  }

  // How a message's files are fitted (`fitFiles`). In a group's chat every member may answer it, each with its own
  // model: the files are fitted for each, and what goes with the message is what fits them all (the least of each
  // file; a PDF as itself only where every member's route takes it).
  private async fitter(saved: SavedChat, chat: ChatRow, model: Model, rows: FileRow[], text: string) {
    const readers = [{ chat, model }];
    if (saved.groupId)
      for (const member of await this.membersOf(saved.groupId)) {
        const other = member.id === chat.assistantId ? null : turnOf(saved, member.id);
        // A member that cannot answer now (no model) reads the files when it can, by their names.
        const its = other && (await this.model(other).catch(() => null));
        if (other && its) readers.push({ chat: other, model: its });
      }
    const sights = await Promise.all(
      readers.map(async (each) => ({
        ...each,
        sees: await this.ai.seesImages(each.model.ref),
        pdfRoute: (await this.ai.takesPdf(each.model.ref)).message,
      })),
    );
    return async (db?: Reader) => {
      const plans: Awaited<ReturnType<ChatService['fitFiles']>>[] = [];
      for (const each of sights)
        plans.push(await this.fitFiles(each.chat, each.model, rows, text, each.sees, each.pdfRoute, db));
      return rows.map((_, at) => {
        const each = plans.map((plan) => plan[at] ?? { end: null, included: false });
        const included = each.every((one) => one.included);
        const ends = each.flatMap((one) => (one.end === null ? [] : [one.end]));
        return {
          end: included && ends.length > 0 ? Math.min(...ends) : null,
          included,
          ...(included && each.every((one) => one.form === 'pdf') && { form: 'pdf' as const }),
        };
      });
    };
  }

  // How much of each file goes with a message, decided once, before it is saved. A line that names each file is
  // reserved first; then, in their order, a file goes whole while it fits with the message and the task's other files
  // and words (counted as this chat's replies are, within the room less what the instructions and the tools take);
  // the first that does not goes as the start that fits in half of what is left, at least LONG_START characters, and
  // it and the ones after it are otherwise named only, for the assistant to open with file_read. Refused only when not
  // even the first file's start fits. The reply's request counts exactly; a message that slips through fails its reply.
  // A picture counts by its pixels and its line (only its line when the model does not see, `sees`): it goes whole or
  // is named, never cut.
  private async fitFiles(
    chat: ChatRow,
    model: Model,
    rows: FileRow[],
    text: string,
    sees: boolean,
    // Whether a PDF goes as itself on this route: then one of at most PDF_PAGES_READ pages goes so when it fits.
    pdfRoute: boolean,
    // Under the chat's lock: the send's own transaction, so that it needs no second connection.
    db: Reader = this.db,
  ): Promise<{ end: number | null; included: boolean; form?: 'pdf' }[]> {
    const multiplier = await this.multiplier(chat.id, model.ref, db);
    // The task being written is the reply that streams and the replies it took on; the messages after the newest reply
    // of another task are the ones it answers, as `request()` counts them: their words and files count too.
    const replies = await db
      .select({ id: messages.id, seq: messages.seq, status: messages.status, continues: messages.continues })
      .from(messages)
      .where(and(eq(messages.chatId, chat.id), eq(messages.role, 'assistant'), isNull(messages.routine)))
      .orderBy(desc(messages.seq))
      .limit(HISTORY_PAGE);
    const task = new Set<string>();
    for (let at = replies.find((row) => row.status === 'streaming')?.id; at && !task.has(at); ) {
      task.add(at);
      at = replies.find((row) => row.id === at)?.continues ?? undefined;
    }
    const settled = replies.find((row) => !task.has(row.id));
    const words = await db
      .select({ text: messages.text, memory: messages.memory })
      .from(messages)
      .where(and(eq(messages.chatId, chat.id), eq(messages.role, 'user'), gt(messages.seq, settled?.seq ?? 0)));
    // Their memory blocks too, as they are sent: with Advanced memory only.
    const [settings] = await db.select({ memory: serverSettings.memory }).from(serverSettings);
    const mode = (settings?.memory as MemorySettings | null)?.mode;
    const advanced = mode === 'advanced';
    const waiting = await db
      .select({
        file: messageFiles.fileId,
        name: messageFiles.name,
        end: messageFiles.end,
        included: messageFiles.included,
        form: messageFiles.form,
      })
      .from(messageFiles)
      .innerJoin(messages, eq(messages.id, messageFiles.messageId))
      .where(
        and(
          eq(messages.chatId, chat.id),
          gt(messages.seq, settled?.seq ?? 0),
          isNull(messageFiles.leftViewAt),
          isNotNull(messageFiles.fileId),
        ),
      );
    const tokensOf = (part: string) => Math.ceil(rawTokens(part) * multiplier);
    let others =
      text +
      words.map((row) => (advanced && row.memory?.block ? `${row.text}\n\n${row.memory.block}` : row.text)).join('\n');
    let otherImages = 0;
    for (const each of waiting) {
      const other =
        each.included &&
        each.file &&
        (await this.files.row(chat.userId, each.file, filesOf(chat), db).catch(() => null));
      if (other && other.kind === 'image') {
        others += photoLine(each.name, other.id, !sees);
        if (sees) otherImages += imageTokens({ width: other.width ?? 0, height: other.height ?? 0 });
      } else if (other && other.kind === 'pdf' && each.form === 'pdf' && pdfRoute) {
        others += pdfLine(each.name, other.id, other.pages ?? 0);
        otherImages += pdfCost((await this.files.pdfText(other, db)).pages, tokensOf);
      } else if (other)
        others += fileBlock(
          each.name,
          (await this.files.textOf(other, db).catch(() => '')).slice(0, each.end ?? undefined),
        );
      else others += fileReference(each.name, false, each.file, true);
    }
    const room = roomOf(model.window, model.maxOutput);
    const references = rows.map((row) =>
      tokensOf(
        isUnreadable(row.kind)
          ? unreadReference(shownName(row), row.id, row.size, true)
          : fileReference(shownName(row), false, row.id, true),
      ),
    );
    let free =
      room -
      Math.min(FIXED_ALLOWANCE, Math.floor(room / 4)) -
      (await this.openWorkCost(chat, model, tokensOf, db)) -
      (await this.skillsCost(chat, model, tokensOf, db)) -
      (await this.serversCost(chat, model, tokensOf, db)) -
      this.aboutYouCost(chat, model, tokensOf) -
      this.suggestPluginsCost(chat, model, tokensOf) -
      this.placesCost(chat, model, tokensOf) -
      (mode === 'basic' ? await this.notesCost(chat, tokensOf, db) : 0) -
      tokensOf(others) -
      otherImages -
      references.reduce((sum, each) => sum + each, 0);
    const plan: { end: number | null; included: boolean; form?: 'pdf' }[] = [];
    let stopped = false;
    let pdfs = 0;
    let pdfBytes = 0;
    for (const [index, row] of rows.entries()) {
      if (stopped) {
        plan.push({ end: null, included: false });
        continue;
      }
      const name = shownName(row);
      // One that Yana cannot read is named, always.
      if (isUnreadable(row.kind)) {
        plan.push({ end: null, included: false });
        continue;
      }
      if (row.kind === 'image') {
        const space = free + (references[index] ?? 0);
        const whole =
          tokensOf(photoLine(name, row.id, !sees)) +
          (sees ? imageTokens({ width: row.width ?? 0, height: row.height ?? 0 }) : 0);
        plan.push({ end: null, included: whole <= space });
        if (whole <= space) free = space - whole;
        continue;
      }
      // A PDF goes as itself when the route takes it, it is short, and it fits with the others (at most PDFS_IN_VIEW, and
      // PDF_BYTES_IN_VIEW together); else as its text, cut at a page when it does not fit.
      const pdf = row.kind === 'pdf' ? await this.files.pdfText(row, db) : null;
      if (pdf && pdfRoute && pdf.pages.length <= PDF_PAGES_READ && pdfs < PDFS_IN_VIEW) {
        const space = free + (references[index] ?? 0);
        const whole = tokensOf(pdfLine(name, row.id, pdf.pages.length)) + pdfCost(pdf.pages, tokensOf);
        if (whole <= space && pdfBytes + row.size <= PDF_BYTES_IN_VIEW) {
          plan.push({ end: null, included: true, form: 'pdf' });
          free = space - whole;
          pdfs += 1;
          pdfBytes += row.size;
          continue;
        }
      }
      const content = pdf ? pdf.text : await this.files.textOf(row, db);
      const whole = tokensOf(fileBlock(name, content));
      // Its line was reserved: a block takes its place.
      const space = free + (references[index] ?? 0);
      if (whole <= space) {
        plan.push({ end: null, included: true });
        free = space - whole;
        continue;
      }
      // The start: as many characters as half of what is free holds, fewer while they count more, cut at a line.
      const half = Math.floor(space / 2);
      let end = Math.min(content.length, Math.floor((half * 4) / multiplier));
      while (end > 0 && tokensOf(content.slice(0, end)) > half) end = Math.floor(end * 0.9);
      end = cutAtLeast(content, 0, end, LONG_START);
      if (end < LONG_START && content.length > LONG_START) {
        const least = cutAtLeast(content, 0, LONG_START, LONG_START);
        const block = fileBlock(name, content.slice(0, least), { id: row.id, next: least, total: content.length });
        if (tokensOf(block) <= space) end = least;
      }
      stopped = true;
      // A PDF's part ends where a page starts, when one does within it; else inside its first page.
      const page = pdf?.starts.findLast((start) => start > 0 && start <= end);
      if (pdf && page) {
        plan.push({ end: page, included: true });
        continue;
      }
      if (end >= LONG_START) plan.push({ end, included: true });
      else if (index === 0) throw new BadRequestException('chat.fileTooLong', { name, model: model.ref.model });
      else plan.push({ end: null, included: false });
    }
    return plan;
  }

  // The open items as a reply reads them: short ids, and the day each was added in the person's time zone.
  // `db`: read through that reader only, with nothing removed (as a message's files are fitted).
  private async openWorkLines(assistantId: string, zone: string, db?: Reader): Promise<OpenWorkLine[]> {
    const rows = db ? await this.openWork.openThrough(db, assistantId) : await this.openWork.open(assistantId);
    // A repeat as its pattern, not its next time: the list stays the same after each time it is sent.
    const reminders = new Map(
      (await this.openWork.remindersThrough(db ?? this.db, assistantId)).map((r) => [
        r.item,
        `${r.repeat && r.start ? pattern(r.repeat, r.start.time) : `${r.date} ${r.time}`}${r.enabled ? '' : ', paused'}`,
      ]),
    );
    return rows.map((item) => ({
      id: shortId(item.id),
      title: item.title,
      notes: item.notes,
      added: dayOf(item.createdAt, zone),
      ...(reminders.has(item.id) && { reminder: reminders.get(item.id) }),
    }));
  }

  // What open work adds to a reply's request, as the files of a message are fitted: its guide, its tools and the list
  // as it is now. Nothing below OPEN_WORK_MIN_WINDOW, where a reply has none of it.
  private async openWorkCost(chat: ChatRow, model: Model, tokensOf: (part: string) => number, db: Reader) {
    if (model.window < OPEN_WORK_MIN_WINDOW) return 0;
    const [person] = await db.select({ name: user.name }).from(user).where(eq(user.id, chat.userId));
    const first = person?.name.trim().split(/\s+/)[0] || 'the person';
    const lines = await this.openWorkLines(chat.assistantId, 'UTC', db);
    return tokensOf(
      `${openWorkGuide(true, true)}\n\n${toolsTextOf(openWorkTools(this.openWork, chat.assistantId, chat.userId))}\n\n${openWorkBlock(first, lines)}`,
    );
  }

  // The skills an assistant lists, within their share of the window. Counted without the chat's multiplier, which
  // changes between replies: the same skills give the same list, for the cache. Undefined with none.
  private async skillList(assistantId: string, window: number, db?: Reader) {
    const lines = await this.plugins.skillLines(assistantId, db);
    return lines.length > 0 ? skillsThatFit(lines, window, rawTokens) : undefined;
  }

  // The server tools a reply offers; undefined with none.
  private async serverChoices(assistantId: string, db?: Reader) {
    const chosen = chooseServerTools(await this.plugins.serverTools(assistantId, db));
    return chosen.length > 0 ? chosen : undefined;
  }

  // What server tools add to a reply's request: their guide and definitions.
  private async serversCost(chat: ChatRow, model: Model, tokensOf: (part: string) => number, db: Reader) {
    if (model.window < OPEN_WORK_MIN_WINDOW) return 0;
    const chosen = await this.serverChoices(chat.assistantId, db);
    if (!chosen) return 0;
    const { tools } = serverRunTools({
      choices: chosen,
      definitions: await this.plugins.toolDefinitions(
        chosen.map((each) => each.toolId),
        db,
      ),
      account: async () => null,
      noted: async () => {},
      allowLoopback: false,
      maxChars: () => 0,
      used: () => {},
    });
    return tokensOf(`${connectedGuide(false)}\n\n${toolsTextOf(tools)}`);
  }

  // What skills add to a reply's request, as open work's: the list and load_skill.
  private async skillsCost(chat: ChatRow, model: Model, tokensOf: (part: string) => number, db: Reader) {
    if (model.window < OPEN_WORK_MIN_WINDOW) return 0;
    const list = await this.skillList(chat.assistantId, model.window, db);
    if (!list) return 0;
    const tool = loadSkillTool({
      lines: list.lines,
      load: async () => null,
      maxChars: () => 0,
      room: () => 0,
      used: () => {},
    });
    return tokensOf(`${skillsBlock(list)}\n\n${toolsTextOf({ load_skill: tool })}`);
  }

  // What Basic memory adds to a reply's request, as open work's: its guide, the notes and remember.
  private async notesCost(chat: ChatRow, tokensOf: (part: string) => number, db: Reader) {
    const notes = await this.memory.notes(chat.assistantId, db);
    const tool = this.memory.remember(chat.assistantId, chat.userId);
    return tokensOf(`${MEMORY_GUIDE}\n\n${notes}\n\n${toolsTextOf({ remember: tool })}`);
  }

  // What suggestions for About you add to a reply's request, as open work's: the guide and the tool, from the same
  // window.
  // What the place tools add to a reply's request, as About you's: they come with the same window.
  private placesCost(chat: ChatRow, model: Model, tokensOf: (part: string) => number) {
    if (model.window < OPEN_WORK_MIN_WINDOW) return 0;
    const person = { userId: chat.userId, assistant: { id: '', name: '' } };
    return tokensOf(
      toolsTextOf({
        ...placesTools(this.places, chat.userId, () => null),
        current_location: locationTool(this.locationAsks, this.phones, person),
      }),
    );
  }

  private aboutYouCost(chat: ChatRow, model: Model, tokensOf: (part: string) => number) {
    if (model.window < OPEN_WORK_MIN_WINDOW) return 0;
    const tool = this.suggestions.tool({
      userId: chat.userId,
      assistantId: chat.assistantId,
      chatId: chat.id,
      replyId: '',
      workflowId: '',
    });
    return tokensOf(`${aboutYouGuide(true)}\n\n${toolsTextOf({ about_you_suggest: tool })}`);
  }

  // The same for the plugins and the skill that a reply can suggest.
  private suggestPluginsCost(chat: ChatRow, model: Model, tokensOf: (part: string) => number) {
    if (model.window < OPEN_WORK_MIN_WINDOW) return 0;
    const tools = this.pluginSuggestions.tools({
      userId: chat.userId,
      assistantId: chat.assistantId,
      reply: null,
      fit: (text) => text,
    });
    const skill = this.skillSuggestions.tool({
      assistantId: chat.assistantId,
      replyId: '',
      workflowId: '',
    });
    return tokensOf(
      `${pluginsGuide(true)}\n\n${skillsGuide(true)}\n\n${toolsTextOf({ ...tools, skill_suggest: skill })}`,
    );
  }

  // Files added in the message box that a sent message carries: they wait to be described after its reply, with its
  // words. Only once: a file sent again keeps the first message.
  private async sentWith(tx: Pick<Db, 'update'>, fileIds: string[], messageId: string): Promise<void> {
    await tx
      .update(files)
      .set({ descriptionState: 'waiting', descriptionMessageId: messageId })
      .where(and(inArray(files.id, fileIds), eq(files.descriptionState, 'draft')));
  }

  // Stops the try of a reply that the person saw, and keeps the text it has. Null when that try is not being written.
  // In a group's chat, the members that were still to answer do not start.
  async stop(userId: string, chatId: string, messageId: string, attempt: number): Promise<ChatMessage | null> {
    const chat = await this.saved(userId, chatId);
    const run = this.runs.get(messageId);
    // A request that waits is answered as the reply ends, and its workflow wakes and ends.
    if (run?.chatId === chat.id && run.attempt === attempt) return this.finish(run, 'stopped');
    // A reply with no run here, as one on DBOS's queue that has not started yet: it ends as stopped under the chat's
    // lock, with the messages that wait (the owner's choice: Stop stops what waits too); then its workflow is cancelled.
    const ended = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select id from chats where id = ${chat.id} for update`);
      const [row] = await tx
        .update(messages)
        .set({ status: 'stopped', endedAt: new Date() })
        .where(
          and(
            eq(messages.id, messageId),
            eq(messages.chatId, chat.id),
            eq(messages.attempt, attempt),
            eq(messages.status, 'streaming'),
            isNotNull(messages.workflowId),
          ),
        )
        .returning();
      const people = row
        ? await tx
            .update(messages)
            .set({ delivery: null })
            .where(and(eq(messages.chatId, chat.id), eq(messages.delivery, 'waiting')))
            .returning()
        : [];
      return { row, people };
    });
    // A run that began meanwhile stops too (its row is no longer `streaming`, so it writes nothing more).
    const begun = this.runs.get(messageId);
    if (!ended.row) {
      if (begun?.chatId === chat.id && begun.attempt === attempt) return this.finish(begun, 'stopped');
      await this.settleOrphan(chat);
      return null;
    }
    if (begun) void this.finish(begun, 'stopped');
    if (ended.row.workflowId) await cancelReply(ended.row.workflowId).catch(() => {});
    for (const each of [ended.row, ...ended.people]) this.publish(chat, each);
    return this.suggestions.markMessage(userId, view(ended.row));
  }

  // A background ask has ended, in one transaction under the main assistant's chat lock (as a reply's end): its row,
  // its line, the notice in the chat, and the follow-up that answers it when the chat is not busy (otherwise the reply
  // being written starts it as it ends, or the person's next reply answers it). False when it had stopped already.
  async backgroundEnded(row: BackgroundRow, end: BackgroundEnd): Promise<boolean> {
    const client = await this.pool.connect();
    let rows: MessageRow[] = [];
    let chat: ChatRow | undefined;
    try {
      await client.query('begin');
      const tx = drizzle(client, { schema });
      const [found] = await tx
        .select()
        .from(chats)
        .where(and(eq(chats.assistantId, row.mainId), eq(chats.userId, row.userId)))
        .for('update');
      chat = (found && turnOf(found)) ?? undefined;
      const state = 'answer' in end ? 'done' : 'failed';
      const [ended] = chat
        ? await tx
            .update(backgroundAsks)
            .set({ status: state, endedAt: new Date() })
            .where(and(eq(backgroundAsks.id, row.id), eq(backgroundAsks.status, 'running')))
            .returning()
        : [];
      if (!chat || !ended) {
        await client.query('rollback');
        return false;
      }
      const [asked] = await tx
        .select({ name: assistants.name })
        .from(assistants)
        .where(eq(assistants.id, row.assistantId));
      const notice: RoutineMessage = {
        kind: 'answered',
        askId: row.id,
        assistantId: row.assistantId,
        name: asked?.name ?? 'The assistant',
        task: row.task,
        ...('failed' in end && { failed: end.failed }),
      };
      const line = await this.markBackground(tx, row, state);
      rows = [...line, ...(await this.addNotice(tx, client, chat, 'answer' in end ? end.answer : '', notice))];
      await client.query('commit');
    } catch (error) {
      await client.query('rollback').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    for (const each of rows) if (chat) this.publish(chat, each);
    return true;
  }

  // A notice that the assistant answers, saved under the chat's lock, and its follow-up when the chat is not busy.
  private async addNotice(
    tx: Pick<Db, 'insert' | 'select'>,
    client: pg.PoolClient,
    chat: ChatRow,
    text: string,
    routine: RoutineMessage,
  ): Promise<MessageRow[]> {
    const waits = routine.kind === 'job' && (await this.repliesInARow(tx, chat.id)) > JOB_REPLIES_MAX;
    const [added] = await tx
      .insert(messages)
      .values({
        chatId: chat.id,
        role: 'assistant',
        ...(chat.groupId && { assistantId: chat.assistantId }),
        text,
        routine: waits ? { ...routine, waits } : routine,
        createdAt: sql`clock_timestamp()`,
      })
      .returning();
    if (!added) throw new Error('The notice could not be saved');
    const rows = [added];
    if (waits) return rows;
    const [busy] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.chatId, chat.id), or(eq(messages.status, 'streaming'), eq(messages.delivery, 'waiting'))))
      .limit(1);
    // The newest reply that Keep going or Try again can still take on keeps them: the notice waits for that, or for
    // the person's next message.
    const [newest] = await tx
      .select({ status: messages.status, continuable: messages.continuable })
      .from(messages)
      .where(and(eq(messages.chatId, chat.id), isNull(messages.routine)))
      .orderBy(desc(messages.seq))
      .limit(1);
    if (!busy && newest?.status !== 'failed' && !newest?.continuable) {
      const id = randomUUID();
      const workflowId = replyWorkflowId(id, 1);
      const [reply] = await tx
        .insert(messages)
        .values({
          id,
          chatId: chat.id,
          role: 'assistant',
          ...(chat.groupId && { assistantId: chat.assistantId }),
          status: 'streaming',
          workflowId,
        })
        .returning();
      await enqueueReply(client, id, workflowId);
      if (reply) rows.push(reply);
    }
    return rows;
  }

  // The replies since the person's last message, the first of which answers it.
  private async repliesInARow(tx: Pick<Db, 'select'>, chatId: string): Promise<number> {
    const [found] = await tx
      .select({ n: count() })
      .from(messages)
      .where(
        and(
          eq(messages.chatId, chatId),
          eq(messages.role, 'assistant'),
          isNull(messages.routine),
          sql`${messages.seq} > coalesce((select max(m.seq) from ${messages} m where m.chat_id = ${chatId} and m.role = 'user'), 0)`,
        ),
      );
    return found?.n ?? 0;
  }

  // A background job of the assistant's computer has ended, as a background ask ends: its row, its line, the notice and
  // the follow-up, in the chat where it was started: a group's while the assistant is in it, else its own. One that was
  // stopped has no notice.
  async jobEnded(row: JobRow, end: JobEnd): Promise<boolean> {
    const [assistant] = await this.db
      .select({ spaceId: assistants.spaceId })
      .from(assistants)
      .where(eq(assistants.id, row.assistantId));
    if (!assistant) return false;
    const vaultHide = await this.vault.hider(assistant.spaceId);
    const secrets = await this.plugins.serverSecrets(row.assistantId);
    const output = hidden(vaultHide(end.output.replaceAll('\0', '').toWellFormed()), secrets).trimEnd();
    if (row.runId) return this.runJobEnded(row, row.runId, { ...end, output });
    const client = await this.pool.connect();
    let rows: MessageRow[] = [];
    let chat: ChatRow | undefined;
    try {
      await client.query('begin');
      const tx = drizzle(client, { schema });
      chat = await this.startedIn(tx, row);
      const [ended] = chat
        ? await tx
            .update(computerJobs)
            .set({ status: end.status, exitCode: end.exitCode, endedAt: new Date() })
            .where(and(eq(computerJobs.id, row.id), eq(computerJobs.status, 'running')))
            .returning()
        : [];
      if (!chat || !ended) {
        await client.query('rollback');
        return false;
      }
      rows = await this.markLine(tx, row, 'computer,job', end.status);
      if (end.status !== 'stopped')
        rows.push(
          ...(await this.addNotice(tx, client, chat, '', {
            kind: 'job',
            jobId: row.id,
            command: row.command,
            exitCode: end.exitCode,
            output: output.length > JOB_OUTPUT ? `[…]\n${output.slice(-JOB_OUTPUT).toWellFormed()}` : output,
            ...(end.ended && { ended: end.ended }),
            startedAt: row.createdAt.toISOString(),
          })),
        );
      await client.query('commit');
    } catch (error) {
      await client.query('rollback').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    if (chat) await this.publishEnded(chat, rows);
    return true;
  }

  // The job of a routine's run: its end goes to the run that waits for it, and nothing to the chat.
  private runJobEnded(row: JobRow, runId: string, end: JobEnd): Promise<boolean> {
    return this.transact(async (tx, client) => {
      const [ended] = await tx
        .update(computerJobs)
        .set({ status: end.status, exitCode: end.exitCode, endedAt: new Date() })
        .where(and(eq(computerJobs.id, row.id), eq(computerJobs.status, 'running')))
        .returning({ id: computerJobs.id });
      if (!ended) return false;
      const [run] = await tx
        .select({ attempts: routineRuns.attempts })
        .from(routineRuns)
        .where(and(eq(routineRuns.id, runId), eq(routineRuns.status, 'running')));
      if (!run) return true;
      await client.query('savepoint wake');
      try {
        await wakeJob(client, workWorkflowId(runId, run.attempts), row.id, end);
      } catch (error) {
        if (!isMissingWorkflow(error)) throw error;
        await client.query('rollback to savepoint wake');
      }
      return true;
    });
  }

  // Enable was pressed on a plugin's card of a reply, also an older one: the assistant goes on with what was asked, by a
  // notice and its follow-up, as after a background job. Not for a card of a message that came by itself, nor when the
  // chat's newest message is no finished reply, nor while a routine's card of its newest reply waits, which a newer one would
  // leave behind.
  async pluginEnabled(userId: string, assistantId: string, replyId: string, cardId: string): Promise<void> {
    const client = await this.pool.connect();
    let rows: MessageRow[] = [];
    let chat: ChatRow | undefined;
    try {
      await client.query('begin');
      const tx = drizzle(client, { schema });
      // A card in a group that the assistant has left: nothing goes on, as `asked` is not in its own chat.
      const own = await this.startedIn(tx, { userId, assistantId, replyId });
      const [newest] = own
        ? await tx
            .select()
            .from(messages)
            .where(and(eq(messages.chatId, own.id), isNull(messages.routine)))
            .orderBy(desc(messages.seq))
            .limit(1)
        : [];
      // In a group, a routine's card waits until its own writer writes again, whoever wrote since.
      const [mine] = own?.groupId
        ? await tx
            .select({ tools: messages.tools })
            .from(messages)
            .where(
              and(eq(messages.chatId, own.id), eq(messages.assistantId, own.assistantId), isNull(messages.routine)),
            )
            .orderBy(desc(messages.seq))
            .limit(1)
        : [newest];
      const [asked] = own
        ? await tx
            .select({ tools: messages.tools })
            .from(messages)
            .where(and(eq(messages.id, replyId), eq(messages.chatId, own.id), isNull(messages.routine)))
        : [];
      const card = ((asked?.tools ?? []) as ToolCall[]).find((call) => call.pluginSuggestion?.id === cardId);
      const { name, reason } = card?.pluginSuggestion ?? {};
      if (
        own &&
        newest?.role === 'assistant' &&
        // In a group others may still be writing: it goes on after them (`noticeToTell`).
        (newest.status === 'complete' || (own.groupId && newest.status === 'streaming')) &&
        // Keep going comes first: no notice that nothing would answer.
        !newest.continuable &&
        name &&
        reason !== undefined &&
        !((mine?.tools ?? []) as ToolCall[]).some((call) => call.proposal && !call.proposal.decision)
      ) {
        chat = own;
        rows = await this.addNotice(tx, client, chat, '', { kind: 'enabled', cardId, name, reason });
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    if (chat) await this.publishEnded(chat, rows);
  }

  // The chat that a job or a video of a reply belongs to, locked: a group's while the assistant is in it, else the
  // assistant's own.
  private async startedIn(tx: Pick<Db, 'select' | 'insert'>, row: Started): Promise<ChatRow | undefined> {
    const inGroup = await this.startedInGroup(tx, row);
    // Its own chat is made when it is first opened, which may not have been yet.
    if (!inGroup)
      await tx.insert(chats).values({ userId: row.userId, assistantId: row.assistantId }).onConflictDoNothing();
    const [found] = await tx
      .select()
      .from(chats)
      .where(
        and(
          inGroup ? eq(chats.groupId, inGroup) : eq(chats.assistantId, row.assistantId),
          eq(chats.userId, row.userId),
        ),
      )
      .for('update');
    return (found && turnOf(found, row.assistantId)) ?? undefined;
  }

  // The group where a reply was written, while its writer is still a member.
  private async startedInGroup(tx: Pick<Db, 'select'>, row: Started): Promise<string | null> {
    const [found] = await tx
      .select({ groupId: groupMembers.groupId })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .innerJoin(
        groupMembers,
        and(eq(groupMembers.groupId, chats.groupId), eq(groupMembers.assistantId, row.assistantId)),
      )
      .where(eq(messages.id, row.replyId));
    return found?.groupId ?? null;
  }

  // The changed line of a job or a video, and its notice. The line's reply is in another chat than the notice when the
  // assistant left the group where it started it.
  private async publishEnded(chat: ChatRow, rows: MessageRow[]): Promise<void> {
    for (const each of rows)
      if (each.chatId === chat.id) this.publish(chat, each);
      else await this.tell({ chatId: each.chatId, messageId: each.id }).catch(() => {});
  }

  // Stop on a background job's line.
  async stopJob(userId: string, jobId: string): Promise<void> {
    const [row] = await this.db
      .select()
      .from(computerJobs)
      .where(and(eq(computerJobs.id, jobId), eq(computerJobs.userId, userId)));
    if (!row) throw new NotFoundException('chat.jobEnded');
    if (!(await this.endJob(row))) throw new ConflictException('chat.jobEnded');
  }

  // Ends a job on its computer, then its row and its line. False when it had ended already.
  private async endJob(row: JobRow): Promise<boolean> {
    if (row.status !== 'running') return false;
    await this.jobs.stop(row);
    if (await this.jobEnded(row, { status: 'stopped', exitCode: null, output: '' })) return true;
    // The look at the jobs saw it stopped first.
    const [now] = await this.db
      .select({ status: computerJobs.status })
      .from(computerJobs)
      .where(eq(computerJobs.id, row.id));
    return now?.status === 'stopped';
  }

  // A video has ended: its file is kept, then its row, its line and its message, in one transaction. False when it had
  // stopped already.
  async videoEnded(row: VideoRow, result: VideoEnd): Promise<boolean> {
    const owner = filesOf({ assistantId: row.assistantId, groupId: await this.startedInGroup(this.db, row) });
    let failed = 'failed' in result ? result.failed : undefined;
    let file: FileView | undefined;
    if ('bytes' in result) {
      // Stopped while it was fetched: nothing is kept.
      const [now] = await this.db.select({ status: videoJobs.status }).from(videoJobs).where(eq(videoJobs.id, row.id));
      if (now?.status !== 'running') return false;
      try {
        file = await this.files.keepVideo(row.userId, owner, row.name, result.bytes, row.description);
      } catch (error) {
        this.logger.warn(`A video was not saved: ${noteError('chat', error)}`);
        failed = 'It was made, but Yana could not save it.';
      }
    }
    const ended = await this.db.transaction(async (tx) => {
      const chat = await this.endVideo(tx, row, failed === undefined ? 'done' : 'failed');
      if (!chat) return null;
      const [message] = await tx
        .insert(messages)
        .values({
          chatId: chat.id,
          role: 'assistant',
          ...(chat.groupId && { assistantId: chat.assistantId }),
          text: file ? row.description : '',
          routine: { kind: 'video', videoId: row.id, name: row.name, ...(failed !== undefined && { failed }) },
          tools: file
            ? [
                {
                  id: row.callId,
                  name: 'generate_video',
                  offset: 0,
                  status: 'done',
                  summary: `Made ${file.name}`,
                  file: { id: file.id, name: file.name, kind: file.kind },
                },
              ]
            : [],
          createdAt: sql`clock_timestamp()`,
        })
        .returning();
      if (!message) throw new Error('The message of a video could not be saved');
      // No reply follows it, so the message itself is what is unread.
      await tx.update(chats).set({ routineSeq: message.seq }).where(eq(chats.id, chat.id));
      return { chat, rows: [...chat.line, message] };
    });
    if (!ended) {
      if (file) await this.files.remove(row.userId, file.id);
      return false;
    }
    await this.publishEnded(ended.chat, ended.rows);
    return true;
  }

  // The end of a video's row and of its line, under its chat's lock. Null when it had ended already.
  private async endVideo(
    tx: Pick<Db, 'execute' | 'select' | 'insert' | 'update'>,
    row: VideoRow,
    state: Exclude<BackgroundState, 'running'>,
  ) {
    const chat = await this.startedIn(tx, row);
    if (!chat) return null;
    const [ended] = await tx
      .update(videoJobs)
      .set({ status: state, endedAt: new Date() })
      .where(and(eq(videoJobs.id, row.id), eq(videoJobs.status, 'running')))
      .returning();
    return ended ? { ...chat, line: await this.markLine(tx, row, 'video', state) } : null;
  }

  // Stop on a video's line: it ends without a message.
  async stopVideo(userId: string, videoId: string): Promise<void> {
    const [row] = await this.db
      .select()
      .from(videoJobs)
      .where(and(eq(videoJobs.id, videoId), eq(videoJobs.userId, userId)));
    const chat = row && (await this.db.transaction((tx) => this.endVideo(tx, row, 'stopped')));
    if (!chat) throw new ConflictException('chat.videoEnded');
    await this.publishEnded(chat, chat.line);
    await this.videos.leave(row, true);
  }

  // Stop on a background ask's line: it ends without a notice, and its item leaves the open work.
  async stopBackground(userId: string, askId: string): Promise<void> {
    const stopped = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(backgroundAsks)
        .where(and(eq(backgroundAsks.id, askId), eq(backgroundAsks.userId, userId)));
      if (!row) throw new NotFoundException(untranslated('No such ask'));
      await tx
        .select({ id: chats.id })
        .from(chats)
        .where(and(eq(chats.assistantId, row.mainId), eq(chats.userId, userId)))
        .for('update');
      const [ended] = await tx
        .update(backgroundAsks)
        .set({ status: 'stopped', endedAt: new Date() })
        .where(and(eq(backgroundAsks.id, askId), eq(backgroundAsks.status, 'running')))
        .returning();
      if (!ended) throw new ConflictException('chat.askEnded');
      return { row: ended, line: await this.markBackground(tx, ended, 'stopped') };
    });
    await this.background.stopped(stopped.row);
    for (const each of stopped.line)
      this.events.publish(userId, {
        type: 'message',
        chatId: each.chatId,
        assistantId: stopped.row.mainId,
        message: view(each),
      });
  }

  // The state on a background ask's line in the reply that started it. A reply still being written writes its lines
  // as it ends, and takes the state from the ask's row then.
  private markBackground(tx: Pick<Db, 'execute' | 'select'>, row: BackgroundRow, state: BackgroundState) {
    return this.markLine(tx, row, 'ask,background', state);
  }

  private async markLine(
    tx: Pick<Db, 'execute' | 'select'>,
    row: { replyId: string; callId: string },
    at: 'ask,background' | 'computer,job' | 'video',
    state: BackgroundState,
  ) {
    const result = await tx.execute(sql`
      update messages set tools = (
        select jsonb_agg(
          case when call->>'id' = ${row.callId} and call #> ${`{${at}}`}::text[] is not null
            then jsonb_set(call, ${`{${at},state}`}::text[], to_jsonb(${state}::text)) else call end
          order by position)
        from jsonb_array_elements(tools) with ordinality as each(call, position))
      where id = ${row.replyId} and status <> 'streaming' and jsonb_array_length(tools) > 0
      returning id`);
    return result.rows.length > 0 ? tx.select().from(messages).where(eq(messages.id, row.replyId)) : [];
  }

  // Answer now: the reply stops waiting for the assistant that its line (`callId`) asks, and answers with what it has.
  // An ask that waits for the one before it is left out as it begins.
  async answerNow(userId: string, chatId: string, messageId: string, attempt: number, callId: string): Promise<void> {
    const chat = await this.own(userId, chatId);
    const run = this.runs.get(messageId);
    const line = run?.tools.find((call) => call.id === callId);
    if (
      run?.chatId !== chat.id ||
      run.attempt !== attempt ||
      line?.name !== 'ask_assistant' ||
      line.status !== 'running'
    )
      throw new ConflictException('chat.notWaitingForAssistant');
    run.leaving.add(callId);
    run.asking.get(callId)?.();
  }

  // Keep going: the newest reply, stopped at its effort limit, goes on from its text and steps, in the same message.
  // Only the try that the person saw, and only one request wins.
  async keepGoing(userId: string, chatId: string, messageId: string, attempt: number): Promise<ChatMessage> {
    const chat = await this.ownOf(userId, chatId, messageId, NOT_CONTINUABLE);
    // It goes on with the model it stopped on, while that model is still there.
    const [paused] = await this.db
      .select({ continuation: messages.continuation })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.chatId, chat.id)));
    const saved = paused?.continuation as Continuation | null | undefined;
    if (!saved || (saved.pausedAt && Date.now() - Date.parse(saved.pausedAt) > KEEP_FOR))
      throw new ConflictException(NOT_CONTINUABLE);
    if (saved.model && !(await this.ai.chosenModel(saved.model))) throw new ConflictException(MODEL_GONE);
    // Learning from the part before ends first, for a while at most: it writes to this try of the reply.
    await Promise.race([this.facts.settled(chat.assistantId), new Promise((done) => setTimeout(done, LEARN_WAIT_MS))]);
    const model: Model = saved.model
      ? { ref: saved.model, ...(await this.ai.windowOf(saved.model)) }
      : await this.model(chat);
    if (this.runs.has(messageId)) throw new ConflictException(STILL_REPLYING);
    const run = this.register(chat, messageId, model);
    const newest = this.db
      .select({ seq: max(messages.seq) })
      .from(messages)
      .where(and(eq(messages.chatId, chat.id), isNull(messages.routine)));
    let reply: MessageRow | undefined;
    try {
      [reply] = await this.db.transaction(async (tx) => {
        // Under the chat's lock, as Send: one of them wins, and a Send that loses waits for this reply.
        await tx.execute(sql`select id from chats where id = ${chat.id} for update`);
        return tx
          .update(messages)
          .set({
            status: 'streaming',
            continuable: false,
            ...reason(null),
            attempt: sql`${messages.attempt} + 1`,
            // The lines as they are now, with what was learned since, are what it goes on from, also after a restart.
            continuation: sql`jsonb_set(${messages.continuation}, '{tools}', ${messages.tools})`,
          })
          .where(
            and(
              eq(messages.id, messageId),
              eq(messages.chatId, chat.id),
              eq(messages.role, 'assistant'),
              eq(messages.status, 'complete'),
              eq(messages.continuable, true),
              eq(messages.attempt, attempt),
              eq(messages.seq, sql`(${newest})`),
            ),
          )
          .returning();
      });
    } catch (error) {
      if (!isUniqueViolation(error) && !isDeadlock(error)) throw error;
    } finally {
      if (!reply) this.forget(run);
    }
    if (!reply) throw new ConflictException(NOT_CONTINUABLE);
    run.continues = reply.continues;
    run.from = reply.continuation as Continuation;
    // The answer goes on after what it said.
    run.text = run.from.text ? `${run.from.text}\n\n` : '';
    run.tools = [...run.from.tools];
    run.sources = [...run.from.sources];
    this.start(run, chat, { ...reply, text: run.text });
    return this.suggestions.markMessage(userId, view({ ...reply, text: run.text }));
  }

  // Try again: the newest reply, failed, is written again in its place. In a group, a failed reply that others have
  // answered after is written again as a new reply at the end, by the same member, while it answers the person's newest
  // message and that member has no newer reply. Only the try that the person saw, and only one request wins when
  // several ask at once.
  async retry(userId: string, chatId: string, messageId: string, attempt: number): Promise<ChatMessage> {
    const chat = await this.ownOf(userId, chatId, messageId, NOT_RETRYABLE);
    const model = await this.model(chat);
    if (this.runs.has(messageId)) throw new ConflictException(STILL_REPLYING);
    let run = this.register(chat, messageId, model);
    // Registered before its row is written, as every run.
    const atEnd = chat.groupId ? this.register(chat, randomUUID(), model) : null;
    const newest = this.db
      .select({ seq: max(messages.seq) })
      .from(messages)
      .where(and(eq(messages.chatId, chat.id), isNull(messages.routine)));
    let reply: MessageRow | undefined;
    try {
      [reply] = await this.db.transaction(async (tx) => {
        await tx.execute(sql`select id from chats where id = ${chat.id} for update`);
        const replaced = await tx
          .update(messages)
          .set({
            status: 'streaming',
            text: '',
            ...reason(null),
            // A committed reminder belongs to the person even if the reply failed afterwards; so does a card for About you
            // or for a plugin, which waits until the person answers it.
            // An ask or a job that runs in the background goes on too, with its line and its Stop. A picture was paid for, and a
            // video goes on. What a plugin's tool did, such as an email it sent, stays done (as `actedNote`).
            tools: sql`coalesce((select jsonb_agg(t || '{"offset":0}'::jsonb) from jsonb_array_elements(${messages.tools}) t where t ? 'reminder' or t ? 'aboutYou' or t ? 'pluginSuggestion' or t ? 'skillSuggestion' or (t->'ask') ? 'background' or (t->'computer') ? 'job' or t ? 'video' or (t->>'name' = 'generate_image' and t->>'status' = 'done') or (t ? 'plugin' and not (t->'plugin') ? 'reads' and not (t->'plugin') ? 'skipped' and (t->'approval' ? 'question' or coalesce(t->'approval'->>'decision', 'allowed') in ('allowed', 'always')))), '[]'::jsonb)`,
            sources: [],
            continuable: false,
            continuation: null,
            attempt: sql`${messages.attempt} + 1`,
          })
          .where(
            and(
              eq(messages.id, messageId),
              eq(messages.chatId, chat.id),
              eq(messages.role, 'assistant'),
              eq(messages.status, 'failed'),
              eq(messages.attempt, attempt),
              eq(messages.seq, sql`(${newest})`),
            ),
          )
          .returning();
        if (replaced.length) await tx.delete(pluginViews).where(eq(pluginViews.messageId, messageId));
        // Try again replaces the answer, unlike Keep going. The old copy is now the only one of its kind.
        if (replaced.length)
          await tx
            .update(savedReplies)
            .set({ messageId: null })
            .where(and(eq(savedReplies.userId, userId), eq(savedReplies.messageId, messageId)));
        if (replaced.length || !atEnd) return replaced;
        const [failed] = await tx
          .select({ seq: messages.seq })
          .from(messages)
          .where(
            and(
              eq(messages.id, messageId),
              eq(messages.chatId, chat.id),
              eq(messages.role, 'assistant'),
              eq(messages.status, 'failed'),
              eq(messages.attempt, attempt),
            ),
          );
        if (!failed) return [];
        const [later] = await tx
          .select({ id: messages.id })
          .from(messages)
          .where(
            and(
              eq(messages.chatId, chat.id),
              gt(messages.seq, failed.seq),
              or(eq(messages.role, 'user'), eq(messages.assistantId, chat.assistantId)),
            ),
          )
          .limit(1);
        if (later) return [];
        // Refused by the database while another reply is being written.
        return tx
          .insert(messages)
          .values({
            id: atEnd.id,
            chatId: chat.id,
            role: 'assistant',
            status: 'streaming',
            assistantId: chat.assistantId,
          })
          .returning();
      });
    } catch (error) {
      // A message that was sent at the same moment has its reply in progress.
      if (!isUniqueViolation(error) && !isDeadlock(error)) throw error;
    } finally {
      if (reply?.id !== run.id) this.forget(run);
      if (atEnd && reply?.id !== atEnd.id) this.forget(atEnd);
    }
    if (!reply) throw new ConflictException(NOT_RETRYABLE);
    if (atEnd && reply.id === atEnd.id) run = atEnd;
    run.continues = reply.continues;
    run.tools = reply.tools as ToolCall[];
    this.start(run, chat, reply);
    return this.suggestions.markMessage(userId, view(reply));
  }

  private async summaryMark(chatId: string): Promise<SummaryMark | null> {
    const [row] = await this.db
      .select({ throughSeq: chatSummaries.throughSeq, createdAt: chatSummaries.createdAt })
      .from(chatSummaries)
      .where(eq(chatSummaries.chatId, chatId))
      .orderBy(desc(chatSummaries.throughSeq))
      .limit(1);
    return row ? { throughSeq: row.throughSeq, createdAt: row.createdAt.toISOString() } : null;
  }

  // The person saw this try of a reply: their other pages and the sidebar stop showing it as new. Only an ended reply
  // of the chat counts, and what they saw never goes back.
  async read(userId: string, chatId: string, messageId: string, attempt: number): Promise<ReadMark> {
    const chat = await this.saved(userId, chatId);
    const [reply] = await this.db
      .select({ seq: messages.seq, attempt: messages.attempt, routine: messages.routine })
      .from(messages)
      .where(
        and(
          eq(messages.id, messageId),
          eq(messages.chatId, chat.id),
          eq(messages.role, 'assistant'),
          eq(messages.attempt, attempt),
          inArray(messages.status, ['complete', 'failed', 'stopped']),
        ),
      );
    if (!reply) throw new NotFoundException('chat.replyNotThere');
    const marks = { seq: chats.readSeq, attempt: chats.readAttempt, routineSeq: chats.readRoutineSeq };
    const [updated] = await this.db
      .update(chats)
      .set(reply.routine ? { readRoutineSeq: reply.seq } : { readSeq: reply.seq, readAttempt: reply.attempt })
      .where(
        and(
          eq(chats.id, chat.id),
          reply.routine
            ? lt(chats.readRoutineSeq, reply.seq)
            : sql`(${chats.readSeq}, ${chats.readAttempt}) < (${reply.seq}::bigint, ${reply.attempt}::integer)`,
        ),
      )
      .returning(marks);
    // Another request may have moved it further meanwhile: the answer is what was seen as it is now.
    const [current] = updated ? [updated] : await this.db.select(marks).from(chats).where(eq(chats.id, chat.id));
    const read = {
      seq: current?.seq ?? chat.readSeq,
      attempt: current?.attempt ?? chat.readAttempt,
      ...(current?.routineSeq && { routineSeq: current.routineSeq }),
    };
    if (updated)
      this.events.publish(
        chat.userId,
        chat.assistantId ? { type: 'read', chatId: chat.id, assistantId: chat.assistantId, read } : { type: 'groups' },
      );
    return read;
  }

  // At start, before any request: a reply left `streaming` by a crash or a restart belongs to no run, so it is ended as
  // failed now, and no assistant shows as working for ever. This holds because one Yana server process owns its
  // database; a second process on the same database would end the first one's live replies.
  async onApplicationBootstrap(): Promise<void> {
    // DBOS takes back the replies whose workflows were left pending, and continues them.
    await launchDurable(this.config.DATABASE_URL);
    // Ended replies' workflows, with what they saved, are deleted a little after they end.
    clearInterval(this.sweeper);
    clearInterval(this.expirer);
    this.sweeper = setInterval(() => {
      void sweepEnded((ids) => this.stillWriting(ids)).catch(() => {});
      void this.background.sweep().catch(() => {});
    }, SWEEP_MS);
    // Keep going is offered for a week; then what it would go on from is deleted.
    this.expirer = setInterval(() => void this.expireContinuations().catch(() => {}), EXPIRE_MS);
    this.sweeper.unref();
    const rows = await this.db
      .select({
        id: messages.id,
        chatId: messages.chatId,
        attempt: messages.attempt,
        tools: messages.tools,
        workflowId: messages.workflowId,
      })
      .from(messages)
      .where(eq(messages.status, 'streaming'));
    for (const row of rows) {
      if (this.runs.has(row.id) || (await this.pending(row.workflowId))) continue;
      await this.transact(async (tx, client) => {
        const ended = await tx
          .update(messages)
          .set({
            status: 'failed',
            endedAt: new Date(),
            ...reason(INTERRUPTED),
            tools: withEnded(row.tools as ToolCall[]),
            continuable: false,
            continuation: null,
          })
          .where(and(eq(messages.id, row.id), eq(messages.attempt, row.attempt), eq(messages.status, 'streaming')))
          .returning({ id: messages.id });
        if (ended.length > 0) await this.closeIn(client, eq(approvals.messageId, row.id), 'denied', 'stop');
      });
      // What waited for it is answered with the person's next message.
      await this.db
        .update(messages)
        .set({ delivery: null })
        .where(and(eq(messages.chatId, row.chatId), eq(messages.delivery, 'waiting')));
    }
  }

  // A clean shutdown, as for an update, leaves the replies in progress to DBOS: nothing more is written for them, and
  // the next start continues them from their saved steps.
  async beforeApplicationShutdown(): Promise<void> {
    this.closing = true;
    clearInterval(this.sweeper);
    clearInterval(this.expirer);
    await shutdownDurable();
  }

  // The end of a reply, in one transaction under the chat's lock: the reply's row, then the person's messages that
  // wait. After Stop they no longer wait; otherwise the next reply is saved and put on DBOS's queue in the same
  // transaction, joined to this reply's task when it ended at a step boundary for them. Nothing happens when the row
  // is no longer this run's, which also makes a replay of the step start nothing twice.
  private async endReply(
    run: Run,
    end: Partial<typeof messages.$inferInsert>,
  ): Promise<{ ended: boolean; next: string | null; people: string[] }> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const tx = drizzle(client, { schema });
      await tx.execute(sql`select id from chats where id = ${run.chatId} for update`);
      // Its background asks, jobs and videos that ended while it was written: their lines say so.
      const ended = end.tools
        ? await tx
            .select({ callId: backgroundAsks.callId, status: backgroundAsks.status })
            .from(backgroundAsks)
            .where(and(eq(backgroundAsks.replyId, run.id), ne(backgroundAsks.status, 'running')))
            .union(
              tx
                .select({ callId: computerJobs.callId, status: computerJobs.status })
                .from(computerJobs)
                .where(and(eq(computerJobs.replyId, run.id), ne(computerJobs.status, 'running'))),
            )
            .union(
              tx
                .select({ callId: videoJobs.callId, status: videoJobs.status })
                .from(videoJobs)
                .where(and(eq(videoJobs.replyId, run.id), ne(videoJobs.status, 'running'))),
            )
        : [];
      const tools = ended.length
        ? (end.tools as ToolCall[]).map((call) => {
            const state = ended.find((each) => each.callId === call.id)?.status;
            return state ? withBackgroundState(call, state) : call;
          })
        : end.tools;
      const [row] = await tx
        .update(messages)
        .set({ ...end, tools, endedAt: new Date() })
        .where(this.mine(run))
        .returning({ id: messages.id });
      if (!row) {
        await client.query('rollback');
        return { ended: false, next: null, people: [] };
      }
      // An answer to a server that its call never went on with.
      await tx.update(approvals).set({ answer: null }).where(eq(approvals.messageId, run.id));
      // However it ended, no request of it waits any more: its workflow wakes (and runs nothing more).
      await this.closeIn(client, eq(approvals.messageId, run.id), 'denied', 'stop');
      const waiting = await tx
        .select({ id: messages.id, seq: messages.seq })
        .from(messages)
        .where(and(eq(messages.chatId, run.chatId), eq(messages.delivery, 'waiting'), gt(messages.seq, run.seq)))
        .orderBy(asc(messages.seq));
      const people = waiting.map((each) => each.id);
      let next: string | null = null;
      // A background ask or job that ended while this reply was written: the assistant's follow-up answers it.
      // Not over a reply that Keep going or Try again can still take on: then the notice waits for that, or for the
      // person's next message.
      const notice =
        !run.groupId && people.length === 0 && end.status !== 'stopped' && end.status !== 'failed' && !end.continuable
          ? await tx
              .select({ id: messages.id })
              .from(messages)
              .where(
                and(
                  eq(messages.chatId, run.chatId),
                  gt(messages.seq, run.seq),
                  sql`${messages.routine}->>'kind' in ('answered', 'job') and not ${messages.routine} ? 'waits'`,
                ),
              )
              .limit(1)
          : [];
      if (notice.length > 0) {
        next = randomUUID();
        const workflowId = replyWorkflowId(next, 1);
        await tx
          .insert(messages)
          .values({ id: next, chatId: run.chatId, role: 'assistant', status: 'streaming', workflowId });
        await enqueueReply(client, next, workflowId);
      }
      // In a group, the person's messages that waited join the turn: the members still to answer read them. After
      // Stop they only stay in the chat.
      if (people.length > 0 && run.groupId) {
        await tx
          .update(messages)
          .set({ delivery: end.status === 'stopped' ? null : 'joined' })
          .where(inArray(messages.id, people));
        if (end.continuable)
          await tx.update(messages).set({ continuable: false, continuation: null }).where(eq(messages.id, run.id));
      }
      if (people.length > 0 && !run.groupId) {
        const joined = end.status === 'complete' && run.handoff !== null;
        await tx
          .update(messages)
          .set({ delivery: end.status !== 'stopped' && joined ? 'joined' : null })
          .where(inArray(messages.id, people));
        // Answered by a new reply, an earlier one that stopped at its limit can no longer go on (only the newest can).
        if (!joined && end.continuable)
          await tx.update(messages).set({ continuable: false, continuation: null }).where(eq(messages.id, run.id));
        if (end.status !== 'stopped') {
          next = randomUUID();
          const workflowId = replyWorkflowId(next, 1);
          await tx.insert(messages).values({
            id: next,
            chatId: run.chatId,
            role: 'assistant',
            status: 'streaming',
            workflowId,
            continues: joined ? run.id : null,
          });
          await enqueueReply(client, next, workflowId);
        }
      }
      // In a group, the next of the members that the person's message asked answers now; Stop ends them all.
      const speaker =
        run.groupId && end.status !== 'stopped'
          ? ((await this.nextSpeaker(tx, { ...run, seq: waiting.at(-1)?.seq ?? run.seq })) ??
            // Then a member whose job ended or whose plugin was enabled meanwhile, unless this reply can still be tried again or go on.
            (end.status === 'failed' || end.continuable ? null : await this.noticeToTell(tx, run.groupId, run.chatId)))
          : null;
      if (speaker) {
        next = randomUUID();
        const workflowId = replyWorkflowId(next, 1);
        await tx.insert(messages).values({
          id: next,
          chatId: run.chatId,
          role: 'assistant',
          status: 'streaming',
          workflowId,
          assistantId: speaker,
        });
        await enqueueReply(client, next, workflowId);
      }
      // A task that ended with an answer no longer needs what its earlier replies did.
      if (!next && end.status === 'complete' && !end.continuable && run.continues)
        await tx.execute(sql`
          with recursive task(id) as (
            select ${run.continues}::uuid
            union select m.continues from messages m join task on m.id = task.id where m.continues is not null
          )
          update messages set continuation = null where id in (select id from task)`);
      await client.query('commit');
      return { ended: true, next, people };
    } catch (error) {
      await client.query('rollback').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  // Of these workflows, those whose reply is still being written, as one that runs again from its saved steps: their
  // steps stay.
  private async stillWriting(workflowIds: string[]): Promise<Set<string>> {
    if (workflowIds.length === 0) return new Set();
    const rows = await this.db
      .select({ workflowId: messages.workflowId })
      .from(messages)
      .where(and(eq(messages.status, 'streaming'), inArray(messages.workflowId, workflowIds)));
    return new Set(rows.map((row) => row.workflowId ?? ''));
  }

  // The connections under the database, for a transaction that DBOS writes in too.
  private get pool(): pg.Pool {
    return (this.db as unknown as { $client: pg.Pool }).$client;
  }

  // Whether the person's messages wait in the chat for the reply being written.
  private async waiting(run: Run): Promise<boolean> {
    const [row] = await this.db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.chatId, run.chatId), eq(messages.delivery, 'waiting'), gt(messages.seq, run.seq)))
      .limit(1);
    return row !== undefined;
  }

  // The person's messages in a chat no longer wait, as when the reply they waited for broke off: they are answered with
  // the next message the person sends. The pages are told.
  private async release(chat: SavedChat | ChatRow): Promise<void> {
    const rows = await this.db
      .update(messages)
      .set({ delivery: null })
      .where(and(eq(messages.chatId, chat.id), eq(messages.delivery, 'waiting')))
      .returning();
    for (const row of rows) this.publish(chat, row);
  }

  // Whether DBOS still has a workflow that will write the reply.
  private async pending(workflowId: string | null): Promise<boolean> {
    if (!workflowId) return false;
    const state = await workflowState(workflowId).catch(() => null);
    return state === 'PENDING' || state === 'ENQUEUED';
  }

  // Ends a reply whose workflow cannot go on: a build changed the steps of a reply in progress without a patch.
  private async workflowFailed(messageId: string, workflowId: string): Promise<void> {
    const [found] = await this.db
      .select({ row: messages, chat: chats })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(and(eq(messages.id, messageId), eq(messages.workflowId, workflowId), eq(messages.status, 'streaming')));
    if (!found) return;
    const run = this.runs.get(messageId);
    if (run?.workflowId === workflowId) {
      await this.finish(run, 'failed', UPDATED);
      return;
    }
    // No step can be saved in a workflow that cannot go on: in a group, the members still to answer do not.
    const ended = await this.failWithoutRun(found, workflowId, UPDATED, false);
    if (ended) await this.release(found.chat);
  }

  // Ends as failed a reply that no run writes (its workflow cannot go on, or its assistant or model is gone), under
  // the chat's lock, and tells the pages. `next`, from a step of its workflow: in a group the next member then
  // answers, as after any reply that failed.
  private async failWithoutRun(
    found: { row: MessageRow; chat: SavedChat },
    workflowId: string,
    error: Said,
    next: boolean,
  ): Promise<MessageRow | null> {
    const client = await this.pool.connect();
    let ended: MessageRow | undefined;
    let joined: MessageRow[] = [];
    try {
      await client.query('begin');
      const tx = drizzle(client, { schema });
      await tx.execute(sql`select id from chats where id = ${found.chat.id} for update`);
      [ended] = await tx
        .update(messages)
        .set({
          status: 'failed',
          endedAt: new Date(),
          ...reason(error),
          tools: withEnded(found.row.tools as ToolCall[]),
          continuable: false,
          continuation: null,
        })
        .where(
          and(eq(messages.id, found.row.id), eq(messages.workflowId, workflowId), eq(messages.status, 'streaming')),
        )
        .returning();
      // In a group, the person's messages that waited for it join the turn, as when a reply ends.
      if (ended && next && found.chat.groupId)
        joined = await tx
          .update(messages)
          .set({ delivery: 'joined' })
          .where(and(eq(messages.chatId, found.chat.id), eq(messages.delivery, 'waiting'), gt(messages.seq, ended.seq)))
          .returning();
      const seq = Math.max(ended?.seq ?? 0, ...joined.map((each) => each.seq));
      const speaker = ended && next ? await this.nextSpeaker(tx, { ...found.chat, chatId: found.chat.id, seq }) : null;
      if (speaker) {
        const id = randomUUID();
        const nextWorkflow = replyWorkflowId(id, 1);
        await tx.insert(messages).values({
          id,
          chatId: found.chat.id,
          role: 'assistant',
          status: 'streaming',
          workflowId: nextWorkflow,
          assistantId: speaker,
        });
        await enqueueReply(client, id, nextWorkflow);
      }
      await client.query('commit');
    } catch (cause) {
      await client.query('rollback').catch(() => {});
      throw cause;
    } finally {
      client.release();
    }
    if (ended) this.publish(found.chat, ended);
    for (const each of joined) this.publish(found.chat, each);
    return ended ?? null;
  }

  // A reply's workflow, as DBOS runs it: the run that started it, or, after a restart, the reply it was writing. A
  // recovered reply starts again on the page (its try goes up and its text is cleared) and its saved steps rebuild it.
  private async runWorkflow(messageId: string, workflowId: string): Promise<void> {
    const live = this.runs.get(messageId);
    // The reply's model is saved as the workflow's first step: a recovered reply goes on with the model it started
    // with, also when the assistant's model was changed in the meantime.
    if (live?.workflowId === workflowId) {
      await savedOnce('model', async () => live.model.ref);
      live.boundaries = await patched(JOIN_PATCH);
      live.fileStep = await patched(FILES_PATCH);
      live.checked = await patched(CALLS_PATCH);
      live.goesOn = await patched(GO_ON_PATCH);
      return this.write(live);
    }
    const [found] = await this.db
      .select({ row: messages, chat: chats })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(and(eq(messages.id, messageId), eq(messages.workflowId, workflowId), eq(messages.status, 'streaming')));
    if (!found || this.runs.has(messageId)) return;
    // In a group, the member whose reply it is. One that is gone (deleted) cannot write it: the reply ends, and the
    // group's chat is free for the next.
    const chat = turnOf(found.chat, found.row.assistantId);
    const first = await isFirstRun(this.pool, workflowId);
    // A reply that waited its turn and never began ends in a step of its own, which starts the next member's; one
    // that is recovered has its steps saved already, and only ends.
    const fail = async (why: Said) =>
      first
        ? savedOnce('unstarted', async () => Boolean(await this.failWithoutRun(found, workflowId, why, true)))
        : Boolean(await this.failWithoutRun(found, workflowId, why, false));
    if (!chat) {
      await fail(INTERRUPTED);
      return;
    }
    let model: Model;
    try {
      const ref = await savedOnce('model', async () => (await this.model(chat)).ref);
      model = { ref, ...(await this.ai.windowOf(ref)) };
    } catch (error) {
      if (isDurableError(error)) throw error;
      // A reply that waited its turn and never began was not interrupted: its assistant has no model.
      const why = first && error instanceof BadRequestException ? say(NO_MODEL) : INTERRUPTED;
      if (await fail(why)) await this.release(chat);
      return;
    }
    // A reply that another reply's end put on the queue starts here for the first time: it is not a recovery. It is
    // claimed under the chat's lock, where Stop ends a reply without a run: one of them wins, and Stop finds the run.
    let claimed: MessageRow | null = null;
    if (first) {
      claimed = await this.db.transaction(async (tx) => {
        await tx.execute(sql`select id from chats where id = ${chat.id} for update`);
        const [current] = await tx
          .select()
          .from(messages)
          .where(
            and(
              eq(messages.id, messageId),
              eq(messages.workflowId, workflowId),
              eq(messages.attempt, found.row.attempt),
              eq(messages.status, 'streaming'),
            ),
          );
        if (!current || this.runs.has(messageId)) return null;
        this.register(chat, messageId, model, workflowId);
        return current;
      });
      if (!claimed) return;
    }
    const run = (claimed && this.runs.get(messageId)) || this.register(chat, messageId, model, workflowId);
    run.boundaries = await patched(JOIN_PATCH);
    run.fileStep = await patched(FILES_PATCH);
    run.checked = await patched(CALLS_PATCH);
    run.goesOn = await patched(GO_ON_PATCH);
    run.continues = found.row.continues;
    if (claimed) {
      run.seq = claimed.seq;
      run.attempt = claimed.attempt;
      this.publish(chat, claimed);
      return this.write(run);
    }
    // A reply that was going on (Keep going) starts again from what it went on from.
    const from = found.row.continuation as Continuation | null;
    run.from = from;
    run.text = from?.text ? `${from.text}\n\n` : '';
    // A retry may already have inherited plugin changes. Keep them until the saved choices identify
    // which calls belong to this attempt and will be replayed from their own steps.
    run.tools = from
      ? [...from.tools]
      : (found.row.tools as ToolCall[]).filter(
          (call) =>
            call.reminder ||
            call.aboutYou ||
            call.pluginSuggestion ||
            call.skillSuggestion ||
            (call.plugin && !call.plugin.reads && !call.plugin.skipped),
        );
    run.sources = [...(from?.sources ?? [])];
    const [row] = await this.db
      .update(messages)
      .set({
        attempt: sql`${messages.attempt} + 1`,
        text: run.text,
        tools: run.tools,
        sources: run.sources,
        ...reason(null),
      })
      .where(and(eq(messages.id, messageId), eq(messages.workflowId, workflowId), eq(messages.status, 'streaming')))
      .returning();
    if (!row) {
      this.forget(run);
      return;
    }
    run.seq = row.seq;
    run.attempt = row.attempt;
    this.publish(chat, row);
    await this.write(run);
  }

  // The text of a reply that has ended, in one of the person's chats.
  async replyText(
    userId: string,
    chatId: string,
    messageId: string,
  ): Promise<{ text: string; assistantId: string | null }> {
    const chat = await this.saved(userId, chatId);
    const [row] = await this.db
      .select({
        text: messages.text,
        role: messages.role,
        status: messages.status,
        assistantId: messages.assistantId,
      })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.chatId, chat.id)));
    if (row?.role !== 'assistant') throw new NotFoundException('chat.replyGone');
    if (row.status === 'streaming') throw new BadRequestException('chat.stillWritten');
    return { text: row.text, assistantId: chat.assistantId ?? row.assistantId };
  }

  // A picture of the assistant's screen that a reply of this person's chat took.
  async screenPicture(userId: string, pictureId: string): Promise<Buffer> {
    const [row] = await this.db
      .select({ data: screenPictures.data })
      .from(screenPictures)
      .innerJoin(messages, eq(messages.id, screenPictures.messageId))
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(and(eq(screenPictures.id, pictureId), eq(chats.userId, userId)));
    if (!row) throw new NotFoundException('chat.pictureGone');
    return row.data;
  }

  // The person's chat with an assistant. A group's chat is not found: what asks for it is not in a group yet.
  async own(userId: string, chatId: string): Promise<ChatRow> {
    const chat = turnOf(await this.saved(userId, chatId));
    if (!chat) throw new NotFoundException('chat.gone');
    return chat;
  }

  // One of the person's chats as a reply of it is written: a group's chat as the member whose reply it is.
  private async ownOf(
    userId: string,
    chatId: string,
    messageId: string,
    gone: typeof NOT_CONTINUABLE | typeof NOT_RETRYABLE,
  ): Promise<ChatRow> {
    const saved = await this.saved(userId, chatId);
    if (!saved.groupId) return this.own(userId, chatId);
    const [row] = await this.db
      .select({ assistantId: messages.assistantId })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.chatId, saved.id), eq(messages.role, 'assistant')));
    const chat = turnOf(saved, row?.assistantId);
    // Its assistant was deleted.
    if (!chat) throw new ConflictException(gone);
    return chat;
  }

  // One of the person's chats as it is saved, a group's too.
  private async saved(userId: string, chatId: string): Promise<SavedChat> {
    const [found] = await this.db
      .select()
      .from(chats)
      .where(and(eq(chats.id, chatId), eq(chats.userId, userId)));
    if (!found) throw new NotFoundException('chat.gone');
    return found;
  }

  // A group's members, in their order.
  private membersOf(groupId: string, db: Reader = this.db) {
    return db
      .select({ id: assistants.id, name: assistants.name, about: assistants.about })
      .from(groupMembers)
      .innerJoin(assistants, eq(assistants.id, groupMembers.assistantId))
      .where(eq(groupMembers.groupId, groupId))
      .orderBy(asc(groupMembers.position));
  }

  // Who answers a message to a group, in order: the members it names with "@" ("@everyone": all of them); else the
  // writer of the reply it answers (Reply); else the members that Yana chooses (`chosen`); else the member that
  // answered last, or the first member where none has. `quote`: the reply it answers. `forComputer`: a file on it opens
  // only on a computer, so Yana chooses among the members that can use theirs.
  private async turns(
    chat: SavedChat,
    groupId: string,
    text: string,
    replyTo?: string,
    forComputer = false,
  ): Promise<{ speakers: string[]; quote: MessageQuote | null; chosen: boolean; fallback?: true }> {
    const members = await this.membersOf(groupId);
    const labels = labelsOf(members.map((member) => member.name));
    let quote: MessageQuote | null = null;
    if (replyTo) {
      const [row] = await this.db
        .select({
          assistantId: messages.assistantId,
          text: messages.text,
          role: messages.role,
          status: messages.status,
        })
        .from(messages)
        .where(and(eq(messages.id, replyTo), eq(messages.chatId, chat.id), isNull(messages.routine)));
      if (row?.role !== 'assistant' || row.status === 'streaming' || !row.text.trim())
        throw new BadRequestException('chat.answeredReplyGone');
      quote = { messageId: replyTo, assistantId: row.assistantId, text: excerpt(row.text) };
    }
    const named = askedIn(text, labels).flatMap((at) => members[at]?.id ?? []);
    if (named.length > 0) return { speakers: named, quote, chosen: false };
    const writer = members.find((member) => member.id === quote?.assistantId);
    if (writer) return { speakers: [writer.id], quote, chosen: false };
    const [last] =
      members.length > 0
        ? await this.db
            .select({ id: messages.assistantId })
            .from(messages)
            .where(
              and(
                eq(messages.chatId, chat.id),
                eq(messages.role, 'assistant'),
                inArray(
                  messages.assistantId,
                  members.map((member) => member.id),
                ),
              ),
            )
            .orderBy(desc(messages.seq))
            .limit(1)
        : [];
    const able = forComputer ? await this.computerUse.membersOf(chat.userId, groupId) : [];
    const labelled = members.map((member, at) => ({ ...member, name: labels[at] ?? member.name }));
    const from = labelled.filter((member) => able.length === 0 || able.includes(member.id));
    const speaker = from.find((member) => member.id === last?.id)?.id ?? from[0]?.id;
    if (!speaker) return { speakers: [], quote, chosen: false };
    const chosen = from.length > 1 ? await this.select(chat, from, labelled, text, speaker, speaker === last?.id) : [];
    if (chosen.length === 0 && from.length < members.length) return { speakers: [speaker], quote, chosen: true };
    return chosen.length > 0
      ? { speakers: chosen, quote, chosen: true }
      : { speakers: [speaker], quote, chosen: false, fallback: true };
  }

  // The members that one small model call chooses to answer a message to a group, in order: asked of the background
  // model of `otherwise`, the member that answers when this chooses none (`answeredLast`: it answered last), at its
  // lowest effort. It reads each member's name and About, the chat's newest messages (none that looks like a secret)
  // and the message. None when it cannot be asked, does not answer in time or names no member.
  private async select(
    chat: SavedChat,
    members: { id: string; name: string; about: string }[],
    // Every member, for who wrote what in the chat.
    all: { id: string; name: string }[],
    text: string,
    otherwise: string,
    answeredLast: boolean,
  ): Promise<string[]> {
    // A message that looks like a secret goes only to the member that answers it.
    if (looksLikeSecret(text)) return [];
    try {
      const ref = (await this.ai.assistantModels(otherwise)).background;
      if (!ref) return [];
      const { firstName } = await this.participants(chat.id, otherwise);
      const newest = await this.db
        .select({ role: messages.role, text: messages.text, assistantId: messages.assistantId })
        .from(messages)
        .where(
          and(
            eq(messages.chatId, chat.id),
            isNull(messages.routine),
            ne(messages.status, 'streaming'),
            ne(messages.text, ''),
          ),
        )
        .orderBy(desc(messages.seq))
        .limit(SELECTOR_HISTORY);
      const history = newest
        .reverse()
        .filter((row) => !looksLikeSecret(row.text))
        .map((row) => ({
          who:
            row.role === 'user'
              ? firstName
              : (all.find((member) => member.id === row.assistantId)?.name ?? FORMER_MEMBER),
          text: row.text,
        }));
      const answer = await this.ai.generate(
        { ...ref, effort: (await this.ai.lowestEffort(ref)) ?? null },
        {
          ...selectorRequest({
            person: firstName,
            members,
            history,
            message: text,
            otherwise: members.find((member) => member.id === otherwise)?.name ?? '',
            answeredLast,
          }),
          maxOutputTokens: SELECT_OUTPUT_TOKENS,
          timeoutMs: SELECT_MS,
        },
        { kind: 'select', userId: chat.userId, assistantId: otherwise, chatId: chat.id },
      );
      const chosen = chosenIn(
        answer.text,
        members.map((member) => member.name),
      ).flatMap((at) => members[at]?.id ?? []);
      // As when a model that thinks first spent its output before it answered.
      if (chosen.length === 0)
        this.logger.warn(
          `Who answers a group's message was not chosen: the answer named no member (${answer.finishReason})`,
        );
      return chosen;
    } catch (error) {
      this.logger.warn(`Who answers a group's message could not be chosen: ${noteError('chat', error)}`);
      return [];
    }
  }

  // In a group, the member that answers after this reply: the first still to answer the person's message (those it
  // named or Yana chose, and those that its replies asked), that is still a member, while the message may get more
  // replies.
  private async nextSpeaker(tx: Reader, run: Pick<Run, 'groupId' | 'chatId' | 'seq'>): Promise<string | null> {
    if (!run.groupId) return null;
    const round = await this.roundOf(tx, run.chatId, run.seq + 1);
    if (!round || round.replies.length >= GROUP_REPLIES_MAX) return null;
    const members = await this.membersOf(run.groupId, tx);
    return groupQueue(round.speakers, round.replies).find((id) => members.some((member) => member.id === id)) ?? null;
  }

  // In a group, the member with the oldest notice of a job's end or of its enabled plugin that it has not answered: it has
  // written nothing since.
  private async noticeToTell(tx: Reader, groupId: string, chatId: string): Promise<string | null> {
    const later = alias(messages, 'later');
    const [notice] = await tx
      .select({ assistantId: groupMembers.assistantId })
      .from(messages)
      .innerJoin(
        groupMembers,
        and(eq(groupMembers.groupId, groupId), eq(groupMembers.assistantId, messages.assistantId)),
      )
      .where(
        and(
          eq(messages.chatId, chatId),
          sql`${messages.routine}->>'kind' in ('job', 'enabled') and not ${messages.routine} ? 'waits'`,
          notExists(
            tx
              .select({ id: later.id })
              .from(later)
              .where(
                and(
                  eq(later.chatId, chatId),
                  eq(later.assistantId, messages.assistantId),
                  isNull(later.routine),
                  gt(later.seq, messages.seq),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(messages.seq))
      .limit(1);
    return notice?.assistantId ?? null;
  }

  // A group's reply among those to the person's message, as it starts. `names`: the members' labels.
  private async groupTurn(run: Run, names: Map<string, string>): Promise<SavedTurn | undefined> {
    const round = await this.roundOf(this.db, run.chatId, run.seq);
    if (!round) return undefined;
    const others = [...names].filter(([id]) => id !== run.assistantId).map(([id, label]) => ({ id, label }));
    // Whose question it answers: the newest reply that asked it, since its own last one.
    const own = round.replies.findLastIndex((reply) => reply.assistantId === run.assistantId);
    // With the reply that the person's message joined, which may have asked it, while it has not answered since.
    const since = [...(own < 0 && round.written ? [round.written] : []), ...round.replies.slice(own + 1)];
    const asker = since.findLast((reply) => reply.status === 'complete' && reply.asked.includes(run.assistantId));
    const mine: GroupReply = { assistantId: run.assistantId, status: 'complete', asked: [] };
    return {
      others,
      waiting: groupQueue(round.speakers, [...round.replies, mine]).filter((id) => names.has(id)),
      // Alone in the group, it has no one to ask.
      room: others.length > 0 ? groupRoom(round.speakers, round.replies, run.assistantId) : 0,
      last: round.replies.length + 1 >= GROUP_REPLIES_MAX,
      askedBy: names.get(asker?.assistantId ?? '') ?? null,
      named:
        round.speakers.includes(run.assistantId) &&
        !round.replies.some((reply) => reply.assistantId === run.assistantId),
    };
  }

  // The person's newest message before `seq` in a group's chat, and its replies before `seq`, in order.
  private async roundOf(
    db: Reader,
    chatId: string,
    seq: number,
  ): Promise<{ speakers: string[]; replies: GroupReply[]; written?: GroupReply } | null> {
    const [asked] = await db
      .select({ seq: messages.seq, speakers: messages.speakers, delivery: messages.delivery })
      .from(messages)
      .where(and(eq(messages.chatId, chatId), eq(messages.role, 'user'), lt(messages.seq, seq)))
      .orderBy(desc(messages.seq))
      .limit(1);
    if (!asked) return null;
    let speakers = asked.speakers ?? [];
    // The reply that was being written when the message was sent.
    let joinedTo: GroupReply | undefined;
    // A message that joined the turn (sent while a reply was written, with any others sent then): the members that
    // still waited answer first, then those that these messages name or Yana chose for them; with none of either,
    // the member that was writing.
    const [written] =
      asked.delivery === 'joined'
        ? await db
            .select({ seq: messages.seq, assistantId: messages.assistantId })
            .from(messages)
            .where(
              and(
                eq(messages.chatId, chatId),
                eq(messages.role, 'assistant'),
                isNull(messages.routine),
                lt(messages.seq, asked.seq),
              ),
            )
            .orderBy(desc(messages.seq))
            .limit(1)
        : [];
    if (written) {
      const sent = await db
        .select({ speakers: messages.speakers })
        .from(messages)
        .where(
          and(
            eq(messages.chatId, chatId),
            eq(messages.role, 'user'),
            gt(messages.seq, written.seq),
            lte(messages.seq, asked.seq),
          ),
        )
        .orderBy(asc(messages.seq));
      const before = await this.roundOf(db, chatId, written.seq + 1);
      joinedTo = before?.replies.at(-1);
      const waited =
        before && before.replies.length < GROUP_REPLIES_MAX ? groupQueue(before.speakers, before.replies) : [];
      const named = [...new Set(sent.flatMap((each) => each.speakers ?? []))].filter((id) => !waited.includes(id));
      speakers = [...waited, ...named];
      if (speakers.length === 0 && written.assistantId) speakers = [written.assistantId];
    }
    const replies = await db
      .select({ assistantId: messages.assistantId, status: messages.status, tools: messages.tools })
      .from(messages)
      .where(
        and(
          eq(messages.chatId, chatId),
          eq(messages.role, 'assistant'),
          isNull(messages.routine),
          gt(messages.seq, asked.seq),
          lt(messages.seq, seq),
        ),
      )
      .orderBy(asc(messages.seq));
    return {
      speakers,
      ...(joinedTo && { written: joinedTo }),
      replies: replies.map((reply) => ({
        assistantId: reply.assistantId,
        status: reply.status,
        asked: askedBy(reply.tools as ToolCall[] | null),
      })),
    };
  }

  // The model that writes the chat's replies, with its window: the assistant's reply model.
  async model(chat: ChatRow): Promise<Model> {
    const ref = (await this.ai.assistantModels(chat.assistantId)).reply;
    if (!ref) throw new BadRequestException(NO_MODEL);
    return { ref, ...(await this.ai.windowOf(ref)) };
  }

  // Includes the short interval between saving a finished reply and scheduling its memory and summary work.
  writing(chatId: string): boolean {
    return [...this.runs.values()].some((run) => run.chatId === chatId);
  }

  // Tells the person's pages that a message changed after it ended, as when learning added lines to a reply.
  private async tell({ chatId, messageId }: { chatId: string; messageId: string }): Promise<void> {
    const [found] = await this.db
      .select({ message: messages, chat: chats })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(and(eq(messages.id, messageId), eq(messages.chatId, chatId)));
    if (found) this.say(found.chat.userId, found.chat, view(found.message));
  }

  // A reply whose card for About you was answered: as the page shows it now (the reply in progress as its run has it),
  // sent to the person's pages and returned.
  async republish(userId: string, chatId: string, replyId: string): Promise<ChatMessage> {
    const [found] = await this.db
      .select({ message: messages, chat: chats })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(and(eq(messages.id, replyId), eq(messages.chatId, chatId), eq(chats.userId, userId)));
    if (!found) throw new NotFoundException('chat.messageGone');
    const run = this.runs.get(replyId);
    const live = run && found.message.status === 'streaming' && run.attempt === found.message.attempt;
    const shown = view(found.message);
    const message = await this.suggestions.markMessage(userId, {
      ...shown,
      ...(live && { text: run.text, tools: run.tools }),
    });
    this.say(userId, found.chat, message);
    return message;
  }

  private publish(chat: SavedChat | ChatRow, row: MessageRow, files?: MessageFile[]): void {
    this.say(chat.userId, chat, view(row, files));
  }

  // A chat's message as the person's pages are told of it: a private chat's by its assistant, a group's by its group.
  private say(
    userId: string,
    chat: { id: string; assistantId: string | null; groupId: string | null },
    message: ChatMessage,
  ): void {
    this.events.publish(userId, messageEvent(chat, message));
  }

  private register(chat: ChatRow, id: string, model: Model, workflowId = ''): Run {
    const run: Run = {
      id,
      seq: 0,
      attempt: 0,
      chatId: chat.id,
      assistantId: chat.assistantId,
      groupId: chat.groupId,
      userId: chat.userId,
      model,
      text: '',
      tools: [],
      outcomes: new Map(),
      fileBytes: {},
      running: new Set(),
      asking: new Map(),
      leaving: new Set(),
      controller: new AbortController(),
      ended: null,
      toolStarted: false,
      workflowId,
      sources: [],
      paused: null,
      from: null,
      approvalSeq: 0,
      deniedTools: new Set(),
      stopNow: false,
      checked: false,
      handoff: null,
      boundaries: false,
      continues: null,
    };
    this.runs.set(id, run);
    return run;
  }

  private forget(run: Run): void {
    if (this.runs.get(run.id) === run) this.runs.delete(run.id);
    this.computers.letGo(run.assistantId, run.workflowId);
    void run.closeServers?.();
  }

  private start(run: Run, chat: ChatRow, reply: MessageRow): void {
    run.seq = reply.seq;
    run.attempt = reply.attempt;
    run.workflowId = replyWorkflowId(reply.id, reply.attempt);
    this.publish(chat, reply);
    void (async () => {
      await this.db
        .update(messages)
        .set({ workflowId: run.workflowId })
        .where(and(eq(messages.id, reply.id), eq(messages.attempt, reply.attempt)));
      await startReply(reply.id, run.workflowId);
    })().catch(async (error) => {
      this.logger.error(`A reply could not start: ${noteError('chat', error)}`);
      await this.finish(run, 'failed', UNEXPECTED);
    });
  }

  // The reply's row while it is still this run's to change.
  private mine(run: Run) {
    return and(eq(messages.id, run.id), eq(messages.attempt, run.attempt), eq(messages.status, 'streaming'));
  }

  // Ends a reply that was cut off: by a restart, or because its ending could not be written. A chat has one
  // `streaming` row at most. Its run is in `runs` before the row is written, so a row that is read first and has no
  // run after that belongs to no one. Return the ID when the reply is still active.
  private async settleOrphan(chat: SavedChat | ChatRow): Promise<string | undefined> {
    const [row] = await this.db
      .select({ id: messages.id, attempt: messages.attempt, tools: messages.tools, workflowId: messages.workflowId })
      .from(messages)
      .where(and(eq(messages.chatId, chat.id), eq(messages.status, 'streaming')));
    if (!row || this.runs.has(row.id) || (await this.pending(row.workflowId))) return row?.id;
    const ended = await this.transact(async (tx, client) => {
      const [done] = await tx
        .update(messages)
        .set({
          status: 'failed',
          endedAt: new Date(),
          ...reason(INTERRUPTED),
          tools: withEnded(row.tools as ToolCall[]),
          continuable: false,
          continuation: null,
        })
        .where(and(eq(messages.id, row.id), eq(messages.attempt, row.attempt), eq(messages.status, 'streaming')))
        .returning();
      if (done) await this.closeIn(client, eq(approvals.messageId, row.id), 'denied', 'stop');
      return done;
    });
    if (ended) {
      this.publish(chat, ended);
      await this.release(chat);
    }
  }

  // Writes the reply: asks the model, tells the pages each piece and each tool call, and ends the reply. It never
  // throws.
  private async write(run: Run): Promise<void> {
    try {
      let request = await this.kept(run, 'request', await this.rebuilt(run, run.model.window, 'request'));
      try {
        await this.stream(run, request);
      } catch (error) {
        // Refused as too long before anything was shown or done: once more, smaller, and the limit is kept.
        if (!(error instanceof AiError) || error.code !== 'context' || run.ended) throw error;
        if (error.limit) await this.ai.learnLimit(run.model.ref, error.limit);
        // An ask with "@Name" ran before the request and is not asked again: the smaller one goes with it.
        if (run.text !== '' || run.tools.some((call) => call.id !== DIRECT_CALL) || run.toolStarted)
          throw new AiError(
            'context',
            run.tools.length > 0 ? taskTooLong(run.model.ref.model) : tooLong(run.model.ref.model),
          );
        // A window whose room is at most three quarters of what was refused, and within a limit the provider named.
        const smaller = Math.min(
          error.limit ?? Number.POSITIVE_INFINITY,
          windowFor(Math.floor(request.counted * 0.75), run.model.maxOutput),
        );
        request = await this.kept(run, 'request-smaller', await this.rebuilt(run, smaller, 'request-smaller'));
        try {
          await this.stream(run, request);
        } catch (again) {
          if (!(again instanceof AiError) || again.code !== 'context') throw again;
          if (again.limit) await this.ai.learnLimit(run.model.ref, again.limit);
          throw new AiError('context', tooLong(run.model.ref.model));
        }
      }
      // A reply that only called tools has said what it did through them; one that handed its task on is not empty.
      const said =
        run.handoff !== null ||
        run.text.trim() !== '' ||
        run.tools.some((call) => call.status === 'done' || call.approval !== undefined);
      // Still cut after going on: what came stays, and the person is told that it is not all.
      const why = run.cut ? TOO_LONG : null;
      await (said ? this.finish(run, 'complete', why) : this.finish(run, 'failed', why ?? EMPTY_REPLY));
    } catch (error) {
      // A saved step that no longer matches this build: the reply cannot go on, and the workflow fails with it.
      if (isDurableError(error)) {
        await this.finish(run, 'failed', UPDATED);
        throw error;
      }
      // The provider said the model takes no pictures: it is learned, and the reply is not sent again without them.
      if (error instanceof AiError && error.code === 'images') {
        await this.ai.learnNoImages(run.model.ref).catch(() => {});
        await this.finish(run, 'failed', cannotSeePictures(run.assistantName ?? 'The assistant'));
        return;
      }
      // A PDF as itself, in a message or in a tool's result: learned, and its text goes from the next reply on.
      if (error instanceof AiError && (error.code === 'pdf' || error.code === 'tool_pdf')) {
        await this.ai.learnNoImages(run.model.ref, error.code === 'pdf' ? 'noPdf' : 'noToolPdf').catch(() => {});
        await this.finish(
          run,
          'failed',
          cannotReadPdfs(run.assistantName ?? 'The assistant', error.code === 'tool_pdf'),
        );
        return;
      }
      // None in a tool's result: learned, and file_read answers in words from the next reply on.
      if (error instanceof AiError && error.code === 'tool_images') {
        await this.ai.learnNoImages(run.model.ref, 'noToolImages').catch(() => {});
        await this.finish(run, 'failed', cannotOpenPictures(run.assistantName ?? 'The assistant'));
        return;
      }
      // Refused for its size: nothing is learned of the model, and its pictures are not sent again.
      if (error instanceof AiError && error.code === 'too_large')
        await this.picturesLeave(run).catch((failure) =>
          this.logger.warn(`Pictures could not leave the view: ${noteError('chat', failure)}`),
        );
      if (run.endsUnsaved) {
        await this.endUnsaved(
          run,
          error instanceof AiError ? thrown(error) : error instanceof Error ? error.message : UNEXPECTED,
        );
        return;
      }
      const known = error instanceof AiError || error instanceof HttpException;
      if (!known) this.logger.error(`A reply failed: ${noteError('chat', error)}`);
      if (error instanceof AiError && error.code === 'context') run.tooLong = true;
      await this.finish(run, 'failed', known ? thrown(error) : UNEXPECTED);
    }
  }

  // Ends a recovered reply before its saved steps are replayed. Its end cannot be a saved step (the next step number is
  // its saved request's), so it is written as a start ends a reply that no workflow writes: failed, with Try again,
  // its requests for approval closed and what waited for it answered with the person's next message.
  private async endUnsaved(run: Run, error: Said | string): Promise<void> {
    run.controller.abort();
    run.ended ??= (async () => {
      try {
        const [found] = await this.db.select().from(chats).where(eq(chats.id, run.chatId));
        const chat = found && turnOf(found, run.assistantId);
        const [row] = await this.db
          .update(messages)
          .set({
            status: 'failed',
            endedAt: new Date(),
            ...reason(error),
            tools: withEnded(run.tools),
            continuable: false,
            continuation: null,
          })
          .where(this.mine(run))
          .returning();
        if (!row) return null;
        await this.db
          .update(approvals)
          .set({ state: 'denied', how: 'stop', decidedAt: new Date() })
          .where(and(eq(approvals.messageId, run.id), eq(approvals.state, 'waiting')));
        await this.db.update(approvals).set({ answer: null }).where(eq(approvals.messageId, run.id));
        await this.db
          .update(messages)
          .set({ delivery: null })
          .where(and(eq(messages.chatId, run.chatId), eq(messages.delivery, 'waiting')));
        if (chat) {
          this.publish(chat, row);
          await this.release(chat);
        }
        return this.suggestions.markMessage(run.userId, view(row));
      } finally {
        this.forget(run);
      }
    })();
    await run.ended;
  }

  // One request of the reply: tells the pages each piece and each tool call as it comes.
  private async stream(run: Run, request: Built): Promise<void> {
    let saved = Date.now();
    const meta = {
      kind: 'reply' as const,
      userId: run.userId,
      assistantId: run.assistantId,
      chatId: run.chatId,
      messageId: run.id,
      attempt: run.attempt,
      workflowId: run.workflowId || null,
      // A request with a PDF as itself is not compared with the provider's count: its cost is a rough one.
      estimate: request.documents > 0 ? undefined : request.estimate,
      images: request.pictures,
    };
    for await (const part of this.ai.streamReply(run.model.ref, request, run.controller.signal, meta)) {
      if (run.ended) break;
      if (part.type === 'usage') {
        run.cut = part.cut;
        continue;
      }
      if (part.type === 'source') {
        addSource(run.sources, part);
        continue;
      }
      if (part.type === 'own-search-refused') {
        this.ai.ownSearchRefused(run.model.ref);
        continue;
      }
      if (part.type === 'paused') {
        run.paused = [...(run.from?.steps ?? []), ...part.steps];
        continue;
      }
      if (part.type === 'handoff') {
        run.handoff = [...(run.from?.steps ?? []), ...part.steps];
        continue;
      }
      if (part.type === 'text') {
        this.events.publish(run.userId, {
          type: 'delta',
          chatId: run.chatId,
          messageId: run.id,
          attempt: run.attempt,
          offset: run.text.length,
          text: part.text,
        });
        run.text += part.text;
      } else if (part.type === 'search-queries') {
        run.outsideRead = true;
        this.setCall(run, {
          id: `google-search:${run.attempt}:${part.step}`,
          name: 'google_search',
          offset: run.text.length,
          status: 'done',
          ...searchLine(WEB_ACTIONS.search, part.queries),
        });
      } else if (part.type === 'tool-call') {
        if (part.own || outsideCall(part.name)) run.outsideRead = true;
        const tool = part.own ? undefined : request.runTools[part.name];
        // A call that asks for approval may have shown its card before its part arrived here: the card stays.
        if (run.tools.some((call) => call.id === part.id && call.approval)) continue;
        this.setCall(run, {
          id: part.id,
          name: part.name,
          offset: run.text.length,
          status: 'running',
          summary: part.own ? 'Checking the web…' : (pendingLine(tool, part.input) ?? 'Working…'),
          ...pluginOf(tool, part.input),
          // A provider can report a query and then stop without giving a result.
          ...(part.own && part.queries && { queries: part.queries }),
        });
      } else {
        // A tool's whole outcome comes with its result, also when DBOS replays a saved step without running it. The
        // provider may only say what it did with its result.
        const id = part.id;
        if (part.type === 'tool-error' && !run.outcomes.has(id))
          this.logger.warn(
            `A ${run.tools.find((call) => call.id === id)?.name ?? 'tool'} call failed: ${String(part.error).slice(0, 300)}`,
          );
        if (part.type === 'tool-result' && !run.outcomes.has(id)) {
          const outcome = part.output as (ToolOutcome & { name?: string }) | undefined;
          const call = run.tools.find((call) => call.id === id);
          const name = call?.name ?? '';
          if (part.own) {
            const queries = [...(part.queries ?? [])];
            for (const query of call?.queries ?? []) if (!queries.includes(query)) queries.push(query);
            const action = part.action
              ? WEB_ACTIONS[part.action]
              : queries.length
                ? WEB_ACTIONS.search
                : 'Used the web';
            run.outcomes.set(id, {
              output: null,
              status: 'done',
              ...searchLine(action, queries),
              name,
            });
          } else if (outcome && typeof outcome === 'object' && 'status' in outcome && 'summary' in outcome)
            run.outcomes.set(id, { ...outcome, name });
        }
        this.settleCall(run, id);
      }
      if (Date.now() - saved >= CHECKPOINT_MS) {
        saved = Date.now();
        await this.checkpoint(run);
      }
    }
  }

  // The ask that the person wrote with "@Name", as a saved step of the reply: after a restart its answer comes back
  // from the step, or from the card that it left, and nothing is asked twice. Its line shows like a call's.
  private async askDirect(
    run: Run,
    context: Parameters<AskWork['tool']>[0],
    mention: { label: string; task: string },
  ): Promise<ToolOutcome> {
    const name = context.team[teamLabels(context.team).indexOf(mention.label)]?.name ?? mention.label;
    // Keep going already shows the line that it answered.
    if (!run.tools.some((call) => call.id === DIRECT_CALL && call.status === 'done'))
      this.setCall(run, {
        id: DIRECT_CALL,
        name: 'ask_assistant',
        offset: 0,
        status: 'running',
        summary: `Asking ${name}…`,
      });
    // Named by the reply, so that Try again and Keep going get the answer back from its card.
    const work = savedOnce('ask-direct', () =>
      this.asks.direct(context, mention, run.controller.signal, { askId: `${run.id}:direct`, lineId: DIRECT_CALL }),
    );
    run.running.add(work);
    try {
      const outcome = await work;
      run.outcomes.set(DIRECT_CALL, { ...outcome, name: 'ask_assistant' });
      this.settleCall(run, DIRECT_CALL);
      return outcome;
    } finally {
      run.running.delete(work);
    }
  }

  private async hasFiles(messageId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: messageFiles.messageId })
      .from(messageFiles)
      .where(eq(messageFiles.messageId, messageId))
      .limit(1);
    return Boolean(row);
  }

  // Adds a tool call of the reply, or brings it up to date, and tells the pages.
  private setCall(run: Run, call: ToolCall): void {
    const index = run.tools.findIndex((item) => item.id === call.id);
    if (index === -1) run.tools.push(call);
    else run.tools[index] = { ...call, offset: run.tools[index]?.offset ?? call.offset };
    const current = run.tools.find((item) => item.id === call.id) ?? call;
    this.events.publish(run.userId, {
      type: 'tool',
      chatId: run.chatId,
      messageId: run.id,
      attempt: run.attempt,
      call: current,
    });
  }

  // A tool call that has ended: as its tool said, or failed when the tool did not run to its end.
  private settleCall(run: Run, id: string): void {
    const call = run.tools.find((item) => item.id === id);
    if (call?.status !== 'running' && call?.status !== 'waiting') return;
    const outcome = run.outcomes.get(id);
    this.setCall(
      run,
      outcome ? withOutcome(call, outcome) : { ...call, status: 'failed', summary: 'Couldn’t finish this.' },
    );
  }

  // The tools of a reply as the model calls them. A tool runs only while its reply is being written, and what it did
  // is kept for the page.
  private chatTools(
    run: Run,
    tools: Record<string, RunTool>,
    hide?: (text: string) => string,
  ): Record<string, ChatTool> {
    return modelTools(tools, {
      signal: run.controller.signal,
      hide,
      // The proposal is the reply. This hook also runs for a completed tool replayed after restart.
      read: (outcome) => {
        if (outcome.proposal) run.stopNow = true;
      },
      callsPerTurn: run.effort?.callsPerTurn ?? Infinity,
      legacy: !run.checked,
      approve: (name, tool, input, call) => this.beforeCall(run, name, tool, input, call),
      ask: (name, tool, input, asks, callId) => this.askFor(run, name, tool, input, asks, callId),
      running: run.running,
      outcomes: run.outcomes,
      started: (name) => {
        run.toolStarted = true;
        if (outsideCall(name)) run.outsideRead = true;
      },
      show: (id, summary) => {
        const call = run.tools.find((each) => each.id === id);
        if (call?.status === 'running') this.setCall(run, { ...call, summary });
      },
      // A picture or a PDF that file_read gave goes as itself, and pictures of a PDF's pages beside their text, also
      // when a saved step gives the result back.
      forModelContent: async (result: unknown) => {
        const outcome = result && typeof result === 'object' ? (result as ToolOutcome) : undefined;
        const part = await partOf(this.files, run.userId, filesOf(run), run.fileBytes, outcome);
        if (part) return part;
        if (outcome?.document)
          return { text: pdfResult(outcome.document.name), images: [], documents: [outcome.document] };
        if (outcome?.images?.length) return { text: JSON.stringify(outcome.output), images: outcome.images };
        const image = outcome?.image;
        return image ? { text: photoResult(image.name), images: [image] } : null;
      },
    });
  }

  // Before a call runs, outside its saved step, so that a recovered reply does the same again: a reply that is ending
  // (Stop, a request that no one answered) runs and asks nothing more; a call that needs approval asks
  // the person, on a card in the reply, and waits for the answer: the person's, or Stop's, a new message's (a Deny),
  // the assistant's deletion, or none by the deadline. The request is made once, in the reply's workflow, and its card
  // is drawn again from its row, also once answered (a recovered reply waits again, and gets an answer that came while
  // the server was down). After a Deny the same tool is refused by code for the rest of the reply.
  private async beforeCall(
    run: Run,
    name: string,
    tool: RunTool,
    input: unknown,
    call: { id: string; step: number; ownRead: boolean },
  ): Promise<{ allowed: true } | { allowed: false; result: ToolOutcome }> {
    const refuse = (outcome: ToolOutcome) => {
      run.outcomes.set(call.id, { ...outcome, name });
      return { allowed: false as const, result: outcome };
    };
    if (run.stopNow || run.ended)
      return refuse({
        output: { error: 'The reply was stopped, so this did not run.' },
        status: 'failed',
        ...CUT_SHORT,
      });
    // Outside material read before this call: the model's own search, an outside call of an earlier step, or the task's.
    const outside =
      call.ownRead || (run.outsideFrom ?? Number.POSITIVE_INFINITY) <= call.step || (run.outsideBefore?.() ?? false);
    const ask = tool.approval?.(input, { outside, always: run.alwaysTools ?? new Set(), id: call.id }) ?? null;
    // An outside call that runs: what it gives counts from the next step.
    const runs = () => {
      if (outsideCall(name)) run.outsideFrom = Math.min(run.outsideFrom ?? Number.POSITIVE_INFINITY, call.step + 1);
    };
    if (!ask) {
      runs();
      return { allowed: true };
    }
    const denied = (how: keyof typeof NOT_ALLOWED) => {
      run.deniedTools.add(ask.as ?? name);
      if (ask.needsYou)
        return refuse({
          output: skippedResult(SKIPPED[how].reason, how === 'message'),
          status: 'failed',
          summary: SKIPPED[how].line(cutLine(ask.detail ?? ask.action, 120)),
        });
      if (ask.codeAsk && (how === 'person' || how === 'earlier' || how === 'message'))
        return refuse({
          output: deniedResult(NO_CODE[how], how === 'message'),
          status: 'failed',
          summary:
            how === 'message' ? 'No code: you wrote instead' : `No code for ${ask.codeAsk.host}: you chose Not now`,
        });
      if (ask.placeAsk && (how === 'person' || how === 'earlier'))
        return refuse({
          output: deniedResult(NO_PLACE[how]),
          status: 'failed',
          summary: `Not added: the place “${ask.placeAsk.name}”`,
        });
      return refuse({
        output: deniedResult(NOT_ALLOWED[how].reason, how === 'message'),
        status: 'failed',
        summary: NOT_ALLOWED[how].line(ask.action),
      });
    };
    if (run.deniedTools.has(ask.as ?? name)) return denied('earlier');
    const seq = run.approvalSeq++;
    const opened = await savedOnce(`approval:${seq}`, async () =>
      this.openApproval(run, seq, call.id, name, ask, await this.checked(run, ask)),
    );
    // The person's mode lets it run (Never ask, or Auto's check), and only its row says that nobody was asked.
    if (opened === 'unasked') {
      ask.unasked?.();
      runs();
      return { allowed: true };
    }
    // A message of the person waits: it counts as Deny, without a card. A reply that has ended asks no one.
    if (opened === 'message') return denied('message');
    if (opened === 'ended') {
      run.stopNow = true;
      return denied('stop');
    }
    const approval = {
      id: opened.id,
      action: ask.action,
      ...(ask.detail && { detail: ask.detail }),
      ...(ask.keyAsk && { keyAsk: ask.keyAsk }),
      ...(ask.loginAsk && { loginAsk: ask.loginAsk }),
      ...(ask.codeAsk && { codeAsk: ask.codeAsk }),
      ...(ask.cardAsk && { cardAsk: ask.cardAsk }),
      ...(ask.docAsk && { docAsk: ask.docAsk }),
      ...(ask.payAsk && { payAsk: ask.payAsk }),
      ...(ask.certAsk && { certAsk: ask.certAsk }),
      ...(ask.needsYou && { needsYou: true as const }),
      ...(ask.placeAsk && { placeAsk: ask.placeAsk }),
      ...((ask.pluginToolId || ask.vault) && !ask.again && !ask.onceOnly && { always: true as const }),
      ...(ask.vault && { vaultUse: ask.vault.use }),
      ...(ask.again && { again: true as const }),
      ...(ask.saves && { saves: true as const }),
      ...(opened.unsure && { unsure: true as const }),
    };
    // The card: waiting, or answered with how it was decided (also when a recovered reply draws it again).
    const show = (row: { state: string; how: string | null; always: boolean } | undefined) => {
      const waiting = row?.state === 'waiting';
      this.setCall(run, {
        id: call.id,
        name,
        offset: run.tools.find((each) => each.id === call.id)?.offset ?? run.text.length,
        status: waiting ? 'waiting' : 'running',
        summary: waiting
          ? ask.needsYou
            ? 'Waiting for you on the computer'
            : ask.codeAsk
              ? `Waiting for the code for ${ask.codeAsk.host}`
              : `Waiting: ${ask.action}`
          : (pendingLine(tool, input) ?? 'Working…'),
        ...pluginOf(tool, input),
        approval: waiting ? approval : { ...approval, decision: decisionOf(row) },
      });
    };
    const state = async () =>
      (
        await this.db
          .select({ state: approvals.state, how: approvals.how, always: approvals.always })
          .from(approvals)
          .where(eq(approvals.id, opened.id))
      )[0];
    const before = await state();
    show(before);
    if (before?.state === 'waiting') {
      await this.checkpoint(run);
      await this.tell({ chatId: run.chatId, messageId: run.id }).catch(() => {});
    }
    // Always waited for, also when it was answered already, so that a recovered reply takes the same steps.
    const answer = await this.answerOf(opened);
    // None by the deadline: it expires, unless someone answered at the last moment.
    if (!answer)
      await this.db
        .update(approvals)
        .set({ state: 'expired', how: 'expired', decidedAt: new Date() })
        .where(and(eq(approvals.id, opened.id), eq(approvals.state, 'waiting')));
    const after = await state();
    show(after);
    if (after?.state === 'allowed') {
      if (after.always)
        run.alwaysTools = new Set([
          ...(run.alwaysTools ?? []),
          ask.vault ? allowKey(ask.vault.itemId, ask.vault.use) : `${ask.as ?? name}:${ask.pluginAccountId ?? ''}`,
        ]);
      runs();
      await this.checkpoint(run);
      return { allowed: true };
    }
    const how = !after?.how || after.how === 'never' || after.how === 'auto' ? 'expired' : after.how;
    // Stop, the deletion and the deadline end the reply after this step: no other call of it runs.
    if (how !== 'person' && how !== 'message') run.stopNow = true;
    const result = denied(how);
    await this.checkpoint(run);
    return result;
  }

  // A question's card on its call: waiting, or answered.
  private async showQuestion(run: Run, name: string, callId: string, id: string, question: ServerQuestion) {
    const [row] = await this.db
      .select({ state: approvals.state, how: approvals.how, answer: approvals.answer })
      .from(approvals)
      .where(eq(approvals.id, id));
    const waiting = row?.state === 'waiting';
    const approval = { id, action: `ask you a question for ${question.server}`, question };
    const shown = run.tools.find((each) => each.id === callId);
    this.setCall(run, {
      id: callId,
      name,
      offset: shown?.offset ?? run.text.length,
      ...(shown?.plugin && { plugin: shown.plugin }),
      status: waiting ? 'waiting' : 'running',
      summary: waiting ? `Waiting: ${question.server} asks you` : `Going on with ${question.server}…`,
      approval: waiting ? approval : { ...approval, decision: decisionOf(row) },
    });
    await this.checkpoint(run);
    if (waiting) await this.tell({ chatId: run.chatId, messageId: run.id }).catch(() => {});
    return row;
  }

  // What a server asked in a call that ended with its questions, asked one after another, and the call gone on with
  // the answers. Outside the call's saved step, as an approval: the cards wait across a restart, a recovered reply takes
  // the same steps, and only the call that goes on is saved, never an answer.
  private async askFor(
    run: Run,
    name: string,
    tool: RunTool,
    input: unknown,
    asks: ServerAsks,
    callId: string,
  ): Promise<ToolOutcome> {
    const stopped = {
      output: { error: 'The reply was stopped, so this did not finish.' },
      status: 'failed' as const,
      ...CUT_SHORT,
    };
    const ids: Record<string, string | null> = {};
    let seq = 0;
    for (const { key, question } of asks.requests) {
      if (run.stopNow || run.ended) return stopped;
      seq = run.approvalSeq++;
      const at = seq;
      const opened = await savedOnce(`approval:${at}`, () =>
        this.openApproval(run, at, callId, name, { action: `ask you a question for ${question.server}`, question }),
      );
      // A question is never let through unasked.
      if (opened === 'ended' || opened === 'unasked') {
        run.stopNow = true;
        return stopped;
      }
      ids[key] = null;
      // A message of the person waits: it counts as Cancel, without a card.
      if (opened === 'message') continue;
      ids[key] = opened.id;
      await this.showQuestion(run, name, callId, opened.id, question);
      if (!(await this.answerOf(opened)))
        await this.db
          .update(approvals)
          .set({ state: 'expired', how: 'expired', decidedAt: new Date() })
          .where(and(eq(approvals.id, opened.id), eq(approvals.state, 'waiting')));
      const row = await this.showQuestion(run, name, callId, opened.id, question);
      if (row?.how !== 'person' && row?.how !== 'message') {
        run.stopNow = true;
        return stopped;
      }
    }
    const resume = tool.resume;
    if (!resume) return stopped;
    const rows = Object.values(ids).filter((id) => id !== null);
    const outcome = await savedOnce(`answers:${seq}`, async () => {
      const saved = rows.length
        ? await this.db
            .select({ id: approvals.id, answer: approvals.answer })
            .from(approvals)
            .where(inArray(approvals.id, rows))
        : [];
      const answers = Object.fromEntries(
        Object.entries(ids).map(([key, id]): [string, QuestionAnswer] => {
          const sealed = saved.find((row) => row.id === id)?.answer;
          return [key, sealed ? this.plugins.openAnswer(sealed) : { action: 'cancel' }];
        }),
      );
      // A page the call needs first was not opened: the call is not made again.
      const no = Object.values(answers).find((answer) => answer.action !== 'accept');
      if (asks.again && no)
        return {
          output: {
            error: `The person ${no.action === 'decline' ? 'declined' : 'cancelled'} what the server asked. Do not call it again unless they ask.`,
          },
          status: 'failed' as const,
          summary: 'Not done: you did not open the page',
        };
      const work = resume(input, asks, answers, { signal: run.controller.signal, callId });
      run.running.add(work);
      return work.finally(() => run.running.delete(work));
    });
    if (rows.length) await this.db.update(approvals).set({ answer: null }).where(inArray(approvals.id, rows));
    return outcome;
  }

  // The person's answer to a question of a server that holds its call open, inside the call's step: Cancel when they
  // stop the reply, write a message, or give none in time.
  private async heldQuestion(
    run: Run,
    question: ServerQuestion,
    call: { callId: string; signal: AbortSignal },
  ): Promise<QuestionAnswer> {
    const name = run.tools.find((each) => each.id === call.callId)?.name ?? '';
    // One left by a call that a restart ended is over; each new one is numbered below the last.
    await this.db
      .update(approvals)
      .set({ state: 'expired', how: 'expired', decidedAt: new Date() })
      .where(and(eq(approvals.workflowId, run.workflowId), lt(approvals.seq, 0), eq(approvals.state, 'waiting')));
    const [{ lowest } = { lowest: 0 }] = await this.db
      .select({ lowest: sql<number>`least(0, coalesce(min(${approvals.seq}), 0))` })
      .from(approvals)
      .where(eq(approvals.workflowId, run.workflowId));
    const opened = await this.openApproval(
      run,
      Number(lowest) - 1,
      call.callId,
      name,
      { action: `ask you a question for ${question.server}`, question },
      null,
      Math.min(HELD_QUESTION_MS, this.config.APPROVAL_WAIT_MS ?? HELD_QUESTION_MS),
    );
    if (typeof opened === 'string') return { action: 'cancel' };
    await this.showQuestion(run, name, call.callId, opened.id, question);
    const read = async () =>
      (await this.db.select({ state: approvals.state }).from(approvals).where(eq(approvals.id, opened.id)))[0];
    while ((await read())?.state === 'waiting' && Date.now() < opened.expiresAt && !call.signal.aborted)
      await new Promise((resolve) => setTimeout(resolve, 500));
    await this.db
      .update(approvals)
      .set({ state: 'expired', how: 'expired', decidedAt: new Date() })
      .where(and(eq(approvals.id, opened.id), eq(approvals.state, 'waiting')));
    const [row] = await this.db.select({ answer: approvals.answer }).from(approvals).where(eq(approvals.id, opened.id));
    // A call that ended meanwhile keeps the line it ended with.
    if (run.tools.find((each) => each.id === call.callId)?.status === 'waiting')
      await this.showQuestion(run, name, call.callId, opened.id, question);
    await this.db.update(approvals).set({ answer: null }).where(eq(approvals.id, opened.id));
    return row?.answer ? this.plugins.openAnswer(row.answer) : { action: 'cancel' };
  }

  // Auto's safety check of a call, before its card: null when it is not checked (another mode, or a card that Auto always
  // shows), else whether it may run. Any failure is a no, and the person decides.
  private async checked(run: Run, ask: AskedCall): Promise<boolean | null> {
    if (onlyPerson(ask) || ask.onceOnly || ask.cardAsk || ask.payAsk || ask.as === 'fill_code:backup') return null;
    const [chat] = await this.db
      .select({ mode: user.approvalMode, userId: user.id })
      .from(chats)
      .innerJoin(user, eq(user.id, chats.userId))
      .where(eq(chats.id, run.chatId));
    if (!chat || (await this.ai.approvalMode(chat.mode)) !== 'auto') return null;
    try {
      const wrote = await this.db
        .select({ text: messages.text, delivery: messages.delivery })
        .from(messages)
        .where(
          and(
            eq(messages.chatId, run.chatId),
            eq(messages.role, 'user'),
            isNull(messages.routine),
            sql`${messages.delivery} is distinct from 'waiting'`,
          ),
        )
        .orderBy(desc(messages.seq))
        .limit(CHECK_MESSAGES);
      return await allowsAction(this.ai, checkRequest(wroteOf(wrote), wholeOf(ask)), {
        kind: 'judge',
        userId: chat.userId,
        assistantId: run.assistantId,
        chatId: run.chatId,
        messageId: run.id,
      });
    } catch (error) {
      this.logger.warn(`The safety check of an action failed: ${noteError('chat', error)}`);
      return false;
    }
  }

  // Whether the person's mode, as it is now, lets a call run without its card, and which: Never ask, or Auto when its
  // check said yes (`checked`). A card for what only the person can give is always shown; paying runs only under Never
  // ask, and within the space's limit for all payments: one for each purchase alone does not limit how many there are.
  private async runsUnasked(
    db: Pick<Db, 'select'>,
    run: Pick<Run, 'chatId' | 'assistantId'>,
    ask: AskedCall,
    checked: boolean | null,
  ): Promise<'never' | 'auto' | null> {
    if (onlyPerson(ask) || ask.onceOnly) return null;
    const [person] = await db
      .select({
        mode: user.approvalMode,
        limit: sql<boolean>`exists (
          select 1 from ${vaultPayLimits} l join ${assistants} a on a.space_id = l.space_id where a.id = ${run.assistantId}
            and l.total is not null
        )`,
      })
      .from(chats)
      .innerJoin(user, eq(user.id, chats.userId))
      .where(eq(chats.id, run.chatId));
    if (!person) return null;
    // A person who never chose a mode has Auto while its check is there: only then was the call checked.
    const mode = person.mode ?? (checked === null ? 'ask' : 'auto');
    if (mode === 'auto') return checked ? 'auto' : null;
    if (mode !== 'never') return null;
    const pays = ask.payAsk || ask.cardAsk;
    return pays && !(person.limit && ask.payAsk?.total !== null) ? null : 'never';
  }

  // The request's row, once for the reply's workflow (a recovered reply finds its own), under the chat's lock as Send
  // and the reply's end: 'ended' when the reply is no longer being written (it asks no one), 'message' when a message
  // of the person waits for it, which counts as Deny. 'unasked' when the person's mode lets it run without a card, as
  // it is now: it is part of the saved step, so a recovered reply does the same again.
  private async openApproval(
    run: Run,
    seq: number,
    callId: string,
    tool: string,
    ask: AskedCall,
    checked: boolean | null = null,
    waitMs = this.config.APPROVAL_WAIT_MS ?? APPROVAL_WAIT_MS,
  ): Promise<{ id: string; expiresAt: number; unsure?: true } | 'message' | 'ended' | 'unasked'> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select id from chats where id = ${run.chatId} for update`);
      const [live] = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(and(this.mine(run), eq(messages.workflowId, run.workflowId)));
      if (!live) return 'ended';
      const unasked = await this.runsUnasked(tx, run, ask, checked);
      // Auto's check has not seen a message that waits, which may take the action back.
      const [waiting] =
        unasked === 'never'
          ? []
          : await tx
              .select({ id: messages.id })
              .from(messages)
              .where(and(eq(messages.chatId, run.chatId), eq(messages.delivery, 'waiting'), gt(messages.seq, run.seq)))
              .limit(1);
      if (waiting) return 'message';
      await tx
        .insert(approvals)
        .values({
          messageId: run.id,
          attempt: run.attempt,
          workflowId: run.workflowId,
          seq,
          callId,
          tool,
          action: ask.action,
          detail: ask.detail ?? null,
          pluginToolId: ask.pluginToolId ?? null,
          pluginAccountId: ask.pluginAccountId ?? null,
          pluginRelease: ask.pluginRelease ?? null,
          vaultItemId: ask.vault?.itemId ?? null,
          vaultUse: ask.vault?.use ?? null,
          question: ask.question ?? null,
          expiresAt: new Date(Date.now() + waitMs),
          ...(unasked && { state: 'allowed' as const, how: unasked, decidedAt: new Date() }),
        })
        .onConflictDoNothing();
      if (unasked) return 'unasked';
      const [row] = await tx
        .select({ id: approvals.id, expiresAt: approvals.expiresAt })
        .from(approvals)
        .where(and(eq(approvals.workflowId, run.workflowId), eq(approvals.seq, seq)));
      if (!row) throw new Error('The request for approval was not saved');
      return { id: row.id, expiresAt: row.expiresAt.getTime(), ...(checked === false && { unsure: true as const }) };
    });
  }

  // Answers the requests that `which` names and that still wait, in the transaction of `client`, and wakes their
  // replies' workflows in it: whoever answers first wins, and an answered request always wakes its reply. A workflow
  // that is gone (an ended reply's, swept) has nothing to wake: its request is answered all the same.
  private async closeIn(
    client: pg.PoolClient,
    which: SQL | undefined,
    state: 'allowed' | 'denied',
    how: 'person' | 'stop' | 'message' | 'deleted',
    always = false,
    answer?: string,
  ): Promise<number> {
    const closed = await drizzle(client, { schema })
      .update(approvals)
      .set({ state, how, decidedAt: new Date(), ...(always && { always }), ...(answer && { answer }) })
      .where(and(eq(approvals.state, 'waiting'), which))
      .returning({ id: approvals.id, workflowId: approvals.workflowId });
    for (const each of closed) {
      await client.query('savepoint wake');
      try {
        await wakeApproval(client, each.workflowId, each.id);
        await client.query('release savepoint wake');
      } catch (error) {
        // Any other failure fails the answer: nothing is saved, and it can be given again.
        if (!isMissingWorkflow(error)) throw error;
        await client.query('rollback to savepoint wake');
      }
    }
    return closed.length;
  }

  private closeApprovals(
    which: SQL,
    state: 'allowed' | 'denied',
    how: 'person' | 'stop' | 'message' | 'deleted',
  ): Promise<number> {
    return this.transact((_, client) => this.closeIn(client, which, state, how));
  }

  // A transaction on a connection of its own, which DBOS writes in too.
  private async transact<T>(work: (tx: Db, client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const result = await work(drizzle(client, { schema }) as unknown as Db, client);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  // The person's answer to a request of their own chat's reply that still waits for it, within its deadline.
  // `withKey`: a card that asks for a key is allowed only once the vault holds what the person gave. `always`: only on a
  // plugin tool's card, whose rule it also sets to Allow, or on one for a vault item, whose use it allows the reply's
  // assistant: in the same transaction, for later replies.
  async answerApproval(
    userId: string,
    approvalId: string,
    decision: 'allow' | 'always' | 'deny' | 'computer',
    withKey = false,
    given?: QuestionAnswer,
  ): Promise<void> {
    const [found] = await this.db
      .select({
        id: approvals.id,
        tool: approvals.tool,
        action: approvals.action,
        pluginToolId: approvals.pluginToolId,
        pluginAccountId: approvals.pluginAccountId,
        pluginRelease: approvals.pluginRelease,
        vaultItemId: approvals.vaultItemId,
        vaultUse: approvals.vaultUse,
        assistantId: writerId,
        question: approvals.question,
      })
      .from(approvals)
      .innerJoin(messages, eq(messages.id, approvals.messageId))
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(and(eq(approvals.id, approvalId), eq(chats.userId, userId)));
    if (!found) throw new NotFoundException('chat.requestGone');
    if (decision === 'computer' && !asksCode(found))
      throw new BadRequestException(untranslated('This card asks for no code.'));
    const answer = decision === 'computer' ? CODE_ON_COMPUTER : given;
    if (asksCode(found) && decision !== 'deny' && !answer) throw new BadRequestException('chat.typeCode');
    if (!takesCode(found) && Boolean(found.question) !== Boolean(answer))
      throw new BadRequestException('chat.answerOnCard');
    if (found.question && answer?.action === 'accept') {
      const [wrong] = Object.keys(questionProblems(found.question.fields ?? [], answer.content ?? {}));
      if (wrong)
        throw new BadRequestException('chat.checkAnswer', {
          question: found.question.fields?.find((each) => each.name === wrong)?.label ?? wrong,
        });
    }
    if (decision === 'allow' && (found.tool === 'vault_ask_key' || found.tool === 'vault_ask_login') && !withKey)
      throw new BadRequestException(found.tool === 'vault_ask_key' ? 'chat.giveKey' : 'chat.giveLogin');
    const always = decision === 'always';
    const toolId = found.pluginToolId;
    const { vaultItemId, vaultUse, assistantId } = found;
    if (always && !toolId && !(vaultItemId && vaultUse && assistantId))
      throw new BadRequestException(untranslated('This request can only be allowed once.'));
    const answered = await this.transact(async (tx, client) => {
      const closed = await this.closeIn(
        client,
        sql`${approvals.id} = ${approvalId} and ${approvals.expiresAt} > now() and exists (
          select 1 from ${messages} m join ${chats} c on c.id = m.chat_id
          where m.id = ${approvals.messageId} and c.user_id = ${userId}
            and ((m.status = 'streaming' and m.workflow_id = ${approvals.workflowId})
              or (m.routine->>'kind' = 'asks' and exists (
                select 1 from ${routineRuns} r where r.id = (m.routine->>'runId')::uuid and r.status = 'running'))))`,
        decision === 'deny' ? 'denied' : 'allowed',
        'person',
        always,
        answer && this.plugins.sealAnswer(answer),
      );
      // A stale card must not restore access or overwrite a block.
      if (closed > 0 && always && toolId) {
        if (found.pluginRelease && (await releaseFailure(tx, userId, found.pluginAccountId, found.pluginRelease)))
          throw new ConflictException('plugins.accessChanged');
        const saved = await tx.execute(sql`
          insert into ${pluginToolRules} (tool_id, account_id, rule)
          select t.id, a.id, 'allow' from ${pluginTools} t
            join ${plugins} p on p.id = t.plugin_id and p.user_id = ${userId}
            join ${pluginAccounts} a on a.plugin_id = p.id
            join ${assistantPluginAccounts} g on g.account_id = a.id and g.assistant_id = ${assistantId}
          where t.id = ${toolId} and a.id = ${found.pluginAccountId} and not (g.restrictions ? t.id::text)
            and (${!!found.pluginRelease?.configuration} or a.installation_only = ${!!found.pluginRelease})
          on conflict (tool_id, account_id) do update set rule = 'allow' where plugin_tool_rules.rule <> 'block'
          returning tool_id`);
        if (!saved.rows.length) throw new ConflictException('plugins.accessChanged');
      }
      if (closed > 0 && always && vaultItemId && vaultUse && assistantId)
        await this.vault.allow(tx, userId, { itemId: vaultItemId, assistantId, use: vaultUse });
      return closed;
    });
    if (answered > 0) return;
    // Read again: another answer may have come between the two.
    const [now] = await this.db.select({ state: approvals.state }).from(approvals).where(eq(approvals.id, approvalId));
    throw new ConflictException(now?.state === 'waiting' ? NO_LONGER_WAITING : ALREADY_ANSWERED);
  }

  // The code the person typed on a card that asks for one: sealed until the step that types it takes it.
  async answerCode(userId: string, approvalId: string, code: string): Promise<void> {
    await this.answerApproval(userId, approvalId, 'allow', false, { action: 'accept', content: { code } });
  }

  // The person's answer to a server's question.
  async answerQuestion(userId: string, approvalId: string, { action, content }: QuestionAnswer): Promise<void> {
    await this.answerApproval(userId, approvalId, action === 'accept' ? 'allow' : 'deny', false, {
      action,
      ...(action === 'accept' && content && { content }),
    });
  }

  // The requests that wait in the replies of these assistants, in a group too (or in all of a person's chats), before
  // they are deleted: their replies are woken and end, so no wait is left open.
  async closeApprovalsOf(owner: { assistantIds?: string[]; userId?: string; chatId?: string }): Promise<void> {
    const assistantIds = owner.assistantIds ?? [];
    if (assistantIds.length === 0 && !owner.userId && !owner.chatId) return;
    await this.closeApprovals(
      sql`${approvals.messageId} in (select m.id from ${messages} m join ${chats} c on c.id = m.chat_id where ${
        owner.userId
          ? sql`c.user_id = ${owner.userId}`
          : owner.chatId
            ? sql`c.id = ${owner.chatId}`
            : sql`coalesce(c.assistant_id, m.assistant_id) in (${sql.join(
                assistantIds.map((id) => sql`${id}::uuid`),
                sql`, `,
              )})`
      })`,
      'denied',
      'deleted',
    );
  }

  // What the model is sent: the instructions, the chat's summary, and the conversation since it, all within what the
  // model takes: `window` tokens, less than the model's when a provider refused a larger request.
  // What a request sends is saved in the reply's workflow: a reply recovered after a restart sends the same
  // instructions and conversation, also when a note was saved or the day changed meanwhile (Anthropic refuses earlier
  // thinking under other instructions).
  private async kept(run: Run, name: string, request: Awaited<ReturnType<ChatService['request']>>) {
    // The text of files in it is saved as where it is: it is read again as the request is sent (see `hydrate`).
    const saved = await savedOnce(name, async () => ({
      system: request.system,
      systemWithoutTools: request.systemWithoutTools,
      messages: this.dehydrate(run, request.messages) as ChatTurn[] | { turns: string; blocks: Block[] },
      shorter: request.fit.shorter,
      maxOutputTokens: request.maxOutputTokens,
      estimate: request.estimate,
      pictures: request.pictures,
      documents: request.documents,
      counted: request.counted,
      search: request.search,
      withoutTools: request.withoutTools ?? null,
    }));
    // Keep the search boundary of the saved conversation, even after a restart with a different model window.
    if (saved.search) request.runTools.chat_search = this.search.tool(saved.search);
    return {
      ...request,
      tools: this.chatTools(run, request.runTools, request.hide),
      system: saved.system,
      systemWithoutTools: saved.systemWithoutTools,
      // A request saved by a build before this one holds its messages whole.
      messages: Array.isArray(saved.messages) ? saved.messages : await this.hydrate(run, saved.messages),
      maxOutputTokens: saved.maxOutputTokens,
      fit: { ...request.fit, shorter: saved.shorter },
      estimate: saved.estimate,
      pictures: saved.pictures ?? 0,
      documents: saved.documents ?? 0,
      counted: saved.counted,
      ...(saved.withoutTools === false && { withoutTools: false as const, toolsRefused: TOOLS_NEEDED }),
    };
  }

  // A part of a file's text that the request carries, to be saved as where it is.
  private track(run: Run, block: string, ref: Block): string {
    run.blocks ??= new Map();
    run.blocks.set(block, ref);
    return block;
  }

  // The request's messages with each part of a file's text in place of a mark that says where it is (in the messages'
  // JSON, where a tool's result holds it escaped once more).
  private dehydrate(run: Run, turns: ChatTurn[]): { turns: string; blocks: Block[] } {
    let json = JSON.stringify(turns);
    const blocks: Block[] = [];
    for (const [block, ref] of run.blocks ?? []) {
      const once = JSON.stringify(block).slice(1, -1);
      const twice = JSON.stringify(once).slice(1, -1);
      if (!json.includes(once) && !json.includes(twice)) continue;
      json = json.replaceAll(twice, `⟦file ${blocks.length} 2⟧`).replaceAll(once, `⟦file ${blocks.length} 1⟧`);
      blocks.push(ref);
    }
    return { turns: json, blocks };
  }

  // The same messages with each part read again, under the file's owner, as it was cut; a file deleted since is its
  // line.
  private async hydrate(run: Run, saved: { turns: string; blocks: Block[] }): Promise<ChatTurn[]> {
    let json = saved.turns;
    for (const [index, ref] of saved.blocks.entries()) {
      const row = await this.files.row(run.userId, ref.fileId, filesOf(run)).catch(() => null);
      const text = row && (await this.files.textOf(row).catch(() => null));
      let block = ref.gone;
      if (row && typeof text === 'string') {
        const end = Math.min(ref.end, text.length);
        block = fileBlock(
          ref.name,
          text.slice(ref.start, end),
          end < text.length ? await this.files.goesOn(row, end, text.length) : undefined,
        );
      }
      const once = JSON.stringify(block).slice(1, -1);
      const twice = JSON.stringify(once).slice(1, -1);
      // Callbacks, so that a "$" in the file's text is kept as it is, never read as a replacement pattern.
      json = json.replaceAll(`⟦file ${index} 2⟧`, () => twice).replaceAll(`⟦file ${index} 1⟧`, () => once);
    }
    return JSON.parse(json) as ChatTurn[];
  }

  // Shared by a reply and the commands that report or use the chat's settings.
  // `member`, in a group's chat: the member whose turn it is.
  async participants(chatId: string, member?: string) {
    const [found] = await this.db
      .select({ assistant: assistants, space: spaces, person: user, searchThrough: chats.searchThrough })
      .from(chats)
      .innerJoin(assistants, eq(assistants.id, sql`coalesce(${chats.assistantId}, ${member ?? null})`))
      .innerJoin(spaces, eq(spaces.id, assistants.spaceId))
      .innerJoin(user, eq(user.id, chats.userId))
      .where(eq(chats.id, chatId));
    if (!found) throw new NotFoundException('chat.gone');
    const { space, person } = found;
    const zone = space.timeZone ?? person.timeZone ?? (await this.settings.get()).timeZone;
    const firstName = person.name.trim().split(/\s+/)[0] || 'the person';
    return { ...found, zone, firstName };
  }

  effort(choice: EffortLevel | null) {
    return this.serverSettings.effectiveEffort(choice);
  }

  // A reply's request. On recovery, a request that its workflow saved is sent again as it was, also when it no longer
  // fits a window learned smaller since: it is built without that check, and `kept` gives back the saved one. One that
  // does not fit by the careful count, on a model that never gave its own, is counted once more by HOPEFUL.
  private async rebuilt(run: Run, window: number, name: string) {
    try {
      return await this.request(run, window);
    } catch (error) {
      if (!(error instanceof AiError) || error.code !== 'context' || !run.workflowId) throw error;
      if (await savedStep(this.pool, run.workflowId, name)) return this.request(run, window, true);
      if ((await this.multiplier(run.chatId, run.model.ref)) !== UNCALIBRATED) throw error;
      return this.request(run, window, false, true);
    }
  }

  // A group's name, and its members' names as the others read them (a name that two share gets its place).
  private async groupOf(groupId: string) {
    const [group] = await this.db
      .select({ name: groups.name, purpose: groups.purpose })
      .from(groups)
      .where(eq(groups.id, groupId));
    const members = await this.membersOf(groupId);
    const labels = labelsOf(members.map((member) => member.name));
    return {
      name: group?.name ?? '',
      purpose: group?.purpose ?? '',
      names: new Map(members.map((member, index) => [member.id, labels[index] ?? ''])),
    };
  }

  // `replay`: rebuilt for a request that its workflow saved; nothing is refused or shortened for the room.
  private async request(run: Run, window: number, replay = false, hopeful = false) {
    const { assistant, space, person, zone, firstName, searchThrough } = await this.participants(
      run.chatId,
      run.assistantId,
    );
    // In a group's chat, a turn has what the assistant has in its own chat, with the group's files in place of its own and
    // the other members to ask in place of its team.
    const group = run.groupId ? await this.groupOf(run.groupId) : null;
    const multiplier = hopeful ? HOPEFUL : await this.multiplier(run.chatId, run.model.ref);
    const cost = (text: string) => Math.ceil(rawTokens(text) * multiplier);
    // A smaller window, as after a refusal, also asks for less output.
    const effective = Math.min(window, run.model.window);
    const room = roomOf(effective, run.model.maxOutput);
    const [summary] = await this.db
      .select()
      .from(chatSummaries)
      .where(eq(chatSummaries.chatId, run.chatId))
      .orderBy(desc(chatSummaries.throughSeq))
      .limit(1);
    // The stored memory blocks are sent, and counted, only with Advanced memory.
    const read = await this.readBack(
      run,
      summary?.throughSeq ?? 0,
      room,
      cost,
      (await this.memory.mode()) === 'advanced',
    );
    // In a group, only its own replies are the assistant's side of the conversation: what another member answered
    // reads as a message to it, under that member's name (`said`). A message sent with Reply says which reply it
    // answers, and one that Yana gave to several members says to whom.
    const memberName = (id: string | null) => group?.names.get(id ?? '') ?? FORMER_MEMBER;
    const before: ((typeof read)[number] & { said?: true })[] = group
      ? read.flatMap((row, at) => {
          if (row.role === 'user' && (row.quote || row.chosen || row.delivery === 'joined')) {
            const lines: string[] = [];
            if (row.delivery === 'joined') {
              // A reply that failed is not in the request: then the message reads as any other.
              const written = read.slice(0, at).findLast((each) => each.role === 'assistant' && !each.routine);
              if (written?.status === 'complete')
                lines.push(
                  joinedInGroup(
                    firstName,
                    written.assistantId === run.assistantId ? null : memberName(written.assistantId),
                  ),
                );
            }
            if (row.quote) {
              const writer = row.quote.assistantId === run.assistantId ? null : memberName(row.quote.assistantId);
              lines.push(quotedInGroup(firstName, writer, row.quote.text));
            }
            // The members that Yana chose for it, those still in the group, when they are several.
            const given = row.chosen ? (row.speakers ?? []).flatMap((id) => group.names.get(id) ?? []) : [];
            if (given.length > 1) lines.push(givenInGroup(given));
            return [{ ...row, text: [...lines, row.text].join('\n') }];
          }
          // The end of another member's job is that member's to tell; its video, reminder or report is there for all.
          if (row.routine && row.assistantId !== run.assistantId) {
            const came = routineInGroup(firstName, row.routine, row.text);
            if (!came) return [];
            const text = saidInGroup(memberName(row.assistantId), came);
            return [{ ...row, role: 'user' as const, said: true as const, routine: null, text, tools: [] }];
          }
          if (row.role !== 'assistant' || row.assistantId === run.assistantId) return [row];
          // The members it asked, each in a line after it; stopped, it asked no one.
          const asks = row.tools.flatMap((call) =>
            row.status === 'complete' && call.name === 'ask_member' && call.status === 'done' && call.ask?.question
              ? [
                  askedInGroup(
                    memberName(row.assistantId),
                    call.ask.assistantId === run.assistantId ? null : memberName(call.ask.assistantId),
                    call.ask.question,
                  ),
                ]
              : [],
          );
          // One that failed says nothing, but what it did with plugins stays done.
          const broke = row.status !== 'complete' && row.status !== 'stopped';
          const said = broke
            ? row.status === 'failed'
              ? actedNote(row.tools)
              : ''
            : [row.text, uncertainNote(row.tools)].filter(Boolean).join('\n\n');
          if (!said.trim() && asks.length === 0) return [];
          return [
            {
              ...row,
              role: 'user' as const,
              said: true as const,
              text: [saidInGroup(memberName(row.assistantId), said), ...asks].join('\n'),
              tools: [],
              sources: [],
              continuation: null,
            },
          ];
        })
      : read;
    const undone = await this.routines.undone(run.userId, run.assistantId, [
      ...run.tools,
      ...before.flatMap((row) => row.tools),
    ]);
    // A card for About you reads as the person answered it, from its own record.
    const cards = await this.suggestions.decisions(run.userId, [...run.tools, ...before.flatMap((row) => row.tools)]);
    const suggested = await this.pluginSuggestions.statesOf(
      [...run.tools, ...before.flatMap((row) => row.tools)].flatMap((call) => call.pluginSuggestion?.id ?? []),
    );
    const skillCards = await this.skillSuggestions.statesOf(
      [...run.tools, ...before.flatMap((row) => row.tools)].flatMap((call) => call.skillSuggestion?.id ?? []),
    );
    const outcome = (call: ToolCall) =>
      call.aboutYou
        ? ABOUT_YOU_LATER[cards.get(call.aboutYou.id) ?? 'waiting']
        : call.pluginSuggestion
          ? suggestedLater(call.pluginSuggestion.name, suggested[call.pluginSuggestion.id])
          : call.skillSuggestion && skillCards[call.skillSuggestion.id]
            ? skillLater(call.skillSuggestion, skillCards[call.skillSuggestion.id] as SkillSuggestionState)
            : call.reminder?.receiptId && undone.has(call.reminder.receiptId)
              ? 'Reminder change undone.'
              : call.ask?.background
                ? `${call.summary} (${BACKGROUND_STATES[call.ask.background.state]})`
                : call.computer?.job
                  ? `${call.summary} (${JOB_STATES[call.computer.job.state]})`
                  : call.video
                    ? `${call.summary} (${VIDEO_STATES[call.video.state]})`
                    : call.ask?.question
                      ? `${call.summary}: ${JSON.stringify(call.ask.question)}`
                      : // With its id, so that the person can ask to change it.
                        call.name === 'generate_image' && call.file?.id
                        ? `${call.summary} (id ${call.file.id})`
                        : // The found messages are not sent again: without a word on them, a model may take back a right answer.
                          call.name === 'chat_search' && call.status === 'done' && call.summary === 'Searched this chat'
                          ? 'Searched this chat and found messages. They are not repeated here; the reply was written with them.'
                          : call.summary;
    const recent = webReferences(before);
    // What the person wrote since the last reply: what memory looks for.
    const lastReply = before.findLastIndex((row) => row.role === 'assistant' && !row.routine);
    // In a group: since the member's own last reply, and not what the other members wrote; when it answers again
    // with nothing new from the person (asked by a member, or tried again), the person's newest message.
    const said = before.filter((row) => row.role === 'user' && !row.said);
    const newest = (
      said
        .filter((row) => row.seq > (before[lastReply]?.seq ?? 0))
        .map((row) => row.text)
        .join('\n') || (group ? (said.at(-1)?.text ?? '') : '')
    ).slice(-4000);
    const memory = await this.memory.forReply(assistant.id, person.id, newest);
    const { limits } = await this.effort(assistant.effortLevel);
    // The AI's own search, when the admin turned it on and the model's route offers it.
    const searchSettings = await this.serverSettings.searchSettings();
    let ownSearch = searchSettings?.useModelSearch
      ? await this.ai.ownSearchFor(run.model.ref, limits.callsPerTurn).catch(() => null)
      : null;
    // What the reply chose is saved in its workflow once: after a restart it goes on with the same limits and the
    // same search, also when the settings changed or the route's refusal was forgotten.
    // The file tools, while the assistant has a file: decided with the other choices, so a recovered reply has the same.
    const hasFiles = await this.files.any(person.id, filesOf(run));
    const asked = before.findLast((row) => row.role === 'user' && !row.said);
    const task = new Set<string>();
    for (let at = run.continues; at && !task.has(at); ) {
      task.add(at);
      at = before.find((row) => row.id === at)?.continues ?? null;
    }
    // What the reply answers comes after it. In a group: after the last reply, of any member, before the person's
    // newest message, so that a member that has not spoken for long answers that message and what followed it.
    const answered =
      (group
        ? read.findLast((row) => row.role === 'assistant' && !row.routine && row.seq < (asked?.seq ?? 0))
        : before.findLast((row) => row.role === 'assistant' && !row.routine && !task.has(row.id))
      )?.seq ?? 0;
    // A job's end counts from there; in a group, from the member's own last reply, as another may have answered since.
    const jobsSince = group
      ? (before.findLast((row) => row.role === 'assistant' && !row.routine && row.assistantId === run.assistantId)
          ?.seq ?? 0)
      : answered;
    const outside = (call: { name: string }) => outsideCall(call.name);
    // In a group: the message that began the request being answered; those that joined it since are part of it.
    const requestSeq = group
      ? (read.findLast((row) => row.role === 'user' && row.delivery !== 'joined')?.seq ?? 0)
      : Number.POSITIVE_INFINITY;
    const earlierSeq = read.findLast((row) => row.role === 'user' && row.seq < requestSeq)?.seq ?? 0;
    // From `read`: `before` leaves out what the other members' tools did.
    const earlierRead = read.some(
      (row) =>
        (task.has(row.id) && (row.tools.some(outside) || row.sources.length > 0)) ||
        (row.routine?.kind === 'job' && row.seq > jobsSince && (!group || row.assistantId === run.assistantId)) ||
        // In a group, a routine's report that came since the person's message before that one.
        (group && row.routine?.kind === 'work' && row.seq > earlierSeq) ||
        // In a group, also what any member read while answering the same request: its words may carry what it read.
        (row.role === 'assistant' &&
          row.seq > requestSeq &&
          (row.routine?.kind === 'job' || row.tools.some(outside) || row.sources.length > 0)),
    );
    let taskHasAttachment = false;
    // Also what the reply read before a pause that Keep going continues (saved with the reply).
    const readBeforePause = Boolean(run.from && (run.from.tools.some(outside) || run.from.sources.length > 0));
    run.outsideBefore = () => taskHasAttachment || earlierRead || readBeforePause;
    run.assistantName = assistant.name;
    // Whether the model sees pictures, chosen with the rest: a recovered reply sends the same request.
    const sight = {
      sees: await this.ai.seesImages(run.model.ref),
      tools: await this.ai.toolImages(run.model.ref),
    };
    const pdfRoute = await this.ai.takesPdf(run.model.ref);
    const noComputer: NoComputer | undefined = !this.computers.on
      ? 'server'
      : run.model.window < OPEN_WORK_MIN_WINDOW
        ? 'window'
        : assistant.computer
          ? undefined
          : 'off';
    const computer = !noComputer;
    // A follow-up answers a background ask's notice, with no message of the person's: it asks no one, also not by an
    // earlier "@Name", and its reminders count from the notice.
    const followUp = !before.some((row) => row.role === 'user' && row.seq > answered);
    const startedBy = followUp ? before.findLast((row) => answersNotice(row) && row.seq > answered) : asked;
    run.choices ??= await savedOnce('choices', async () => ({
      fileTools: hasFiles,
      writeFiles: run.model.window >= OPEN_WORK_MIN_WINDOW,
      pictures: run.model.window >= OPEN_WORK_MIN_WINDOW && (await this.ai.pictureModel()) !== null,
      videos: run.model.window >= OPEN_WORK_MIN_WINDOW && (await this.ai.videoModel()) !== null,
      reminderAt: startedBy?.createdAt.toISOString(),
      initialCallIds: run.tools.map((call) => call.id),
      images: sight,
      pdf: pdfRoute,
      effort: {
        // A reply with the computer may take more turns: work on it takes many small commands.
        turns: computer ? limits.computerTurns : limits.turns,
        callsPerTurn: limits.callsPerTurn,
        stuckRepeats: limits.stuckRepeats,
        stuckFailedTurns: limits.stuckFailedTurns,
      },
      ownSearch: ownSearch !== null,
      // The practice action, while the server offers it: a recovered reply offers what the first try did.
      practice: !group && this.config.APPROVAL_PRACTICE === 'on',
      // As open work: only with a window of at least OPEN_WORK_MIN_WINDOW, where the guide and the tool fit.
      aboutYou: run.model.window >= OPEN_WORK_MIN_WINDOW,
      suggestPlugins: assistant.suggestions && run.model.window >= OPEN_WORK_MIN_WINDOW,
      suggestSkills: run.model.window >= OPEN_WORK_MIN_WINDOW ? { offers: assistant.suggestions } : undefined,
      vault: run.model.window >= OPEN_WORK_MIN_WINDOW,
      vaultAllows: await this.vault.allows(assistant.id),
      computer,
      ...(noComputer && { noComputer }),
      places: run.model.window >= OPEN_WORK_MIN_WINDOW,
      // Only with a window of at least OPEN_WORK_MIN_WINDOW; below it the reply is as without open work.
      openWork: run.model.window >= OPEN_WORK_MIN_WINDOW ? await this.openWorkLines(assistant.id, zone) : undefined,
      recalled: memory?.kind === 'advanced' ? await memory.recall() : undefined,
      team:
        !group && space.mainAssistantId === assistant.id
          ? await this.asks.team(person.id, space.id, assistant.id)
          : undefined,
      skills:
        run.model.window >= OPEN_WORK_MIN_WINDOW ? await this.skillList(assistant.id, run.model.window) : undefined,
      servers: run.model.window >= OPEN_WORK_MIN_WINDOW ? await this.serverChoices(assistant.id) : undefined,
      turn: group ? await this.groupTurn(run, group.names) : undefined,
    }));
    const { turn } = run.choices;
    // "@Name" reaches the other assistants on any model; the list and the tool only with a window where they fit.
    const roster = run.choices.team?.length && !followUp ? run.choices.team : undefined;
    const team = roster && run.model.window >= OPEN_WORK_MIN_WINDOW ? roster : undefined;
    // Advanced memory: the facts recalled when the reply started. A reply begun on an older build recalls them for each
    // request and sends them in that request only, as it did.
    const advanced = memory?.kind === 'advanced';
    // A reply that began with Advanced memory, rebuilt after it was turned off: its saved request holds facts that are
    // no longer to be sent. It ends, and Try again writes it as memory is now.
    // Its end is written outside a saved step: a recovered workflow is at the step of its saved request, not its end.
    if (run.choices.recalled !== undefined && !advanced) {
      run.endsUnsaved = true;
      throw new ConflictException(MEMORY_CHANGED);
    }
    const legacyRecall = advanced && run.choices.recalled === undefined;
    const recalled = memory?.kind !== 'advanced' ? [] : (run.choices.recalled ?? (await memory.recall()));
    // A recovered reply may already show a reminder from its own saved steps. It gets the same ID
    // on replay. Only Try again inherits changes that the model must not make a second time.
    const initialCallIds = run.choices.initialCallIds ?? run.tools.map((call) => call.id);
    run.tools = run.tools.filter((call) => !call.plugin || initialCallIds.includes(call.id));
    const committed = run.from ? [] : run.tools.filter((call) => call.reminder && initialCallIds.includes(call.id));
    const triedBefore = run.from ? [] : run.tools.filter((call) => initialCallIds.includes(call.id));
    // An earlier try's calls are in its note only: what they read is not in this reply.
    const inherited = new Set(triedBefore.map((call) => call.id));
    const askedBefore = triedBefore.filter((call) => call.ask?.background);
    const jobsBefore = triedBefore.filter((call) => call.computer?.job);
    const videosBefore = triedBefore.filter((call) => call.video);
    const madeBefore = triedBefore.filter((call) => call.name === 'generate_image' && call.status === 'done');
    // Only the reminder note limits the routine tool; both go with the request.
    const retry = committed.length
      ? `Reminder actions from the earlier attempt (do not repeat): ${committed.map(outcome).join('; ')}. List to check the current state.`
      : null;
    const askedAgain =
      [
        askedBefore.length &&
          `Asks from the earlier attempt (do not ask again): ${askedBefore.map(outcome).join('; ')}.`,
        jobsBefore.length &&
          `Background jobs from the earlier attempt (do not start them again): ${jobsBefore.map(outcome).join('; ')}.`,
        videosBefore.length &&
          `Videos from the earlier attempt (do not start them again): ${videosBefore.map(outcome).join('; ')}.`,
        madeBefore.length &&
          `Pictures from the earlier attempt, which show under this answer (do not make them again, only what is still missing): ${madeBefore.map(outcome).join('; ')}.`,
        actedNote(triedBefore),
      ]
        .filter(Boolean)
        .join(' ') || null;
    run.effort = run.choices.effort;
    run.images = run.choices.images ?? sight;
    run.pdf = run.choices.pdf ?? pdfRoute;
    if (!run.choices.ownSearch) ownSearch = null;
    else if (!ownSearch)
      ownSearch = await this.ai.ownSearchFor(run.model.ref, run.effort.callsPerTurn, true).catch(() => null);
    // The room a page read may fill, set once the request is fitted below.
    // What all of the reply's page reads may fill together, in characters; each read takes at most a quarter of what is
    // still free, so that many reads still leave room for the answer.
    let pageRoom = 32_000;
    const writer = { assistantId: assistant.id, replyId: run.id };
    // The space's vault values, taken out of whatever a tool gives the model.
    const vaultHide = await this.vault.hider(space.id);
    // And the keys of the servers this assistant uses, with what the person types for a server during the reply.
    const serverSecrets = run.choices.servers?.length ? await this.plugins.serverSecrets(assistant.id) : [];
    const hide = (text: string) => hidden(vaultHide(text), serverSecrets);
    const askContext = roster && {
      userId: person.id,
      spaceId: space.id,
      mainId: assistant.id,
      mainName: assistant.name,
      workflowId: run.workflowId,
      replyId: run.id,
      team: roster,
      // A page that the asked assistant reads: only what the person wrote in this chat, or what its own search found.
      ...(this.config.WEB_ADDRESS_RULE !== 'off' && { allowed: (url: string) => this.allowedAddress(run, url) }),
      background: (member: TeamMember, task: string, ids: { id: string; callId: string }, handoff?: Handoff) =>
        this.background.start(
          { userId: person.id, spaceId: space.id, mainId: assistant.id, replyId: run.id },
          member,
          task,
          ids,
          handoff,
        ),
      waiting: (lineId: string, leave: () => void) => {
        run.asking.set(lineId, leave);
        if (run.leaving.has(lineId)) leave();
        return () => {
          run.asking.delete(lineId);
          run.leaving.delete(lineId);
        };
      },
    };
    const askTool = team && askContext && this.asks.tool(askContext);
    // "@Name" at the start of the person's newest message, without files: Yana asks that assistant itself, before the
    // model runs, so that it reaches it on any model. One of the reply's asks. Keep going finds its card and asks again
    // nothing.
    const mention = askContext && asked ? mentionOf(asked.text, askContext.team) : null;
    if (mention && askContext && !run.direct && !(await this.hasFiles(asked?.id ?? '')))
      run.direct = { ...mention, outcome: await this.askDirect(run, askContext, mention) };
    if (run.direct) askTool?.completed?.(run.direct.outcome);
    // Why the person's saved things (routines, places) may not be changed now: after outside material was read.
    // `asked`: a new reminder or place that the person saved on its card, or that was written before any was read.
    const changeRestriction = (asked = false) =>
      retry ??
      (asked
        ? null
        : taskHasAttachment ||
            earlierRead ||
            run.outsideRead ||
            run.sources.length ||
            run.tools.some((call) => outside(call) && !inherited.has(call.id))
          ? 'Ask the person to request this change separately, without reading outside material.'
          : null);
    await run.closeServers?.();
    const required = new RequiredSkills({
      load: (id) => this.plugins.requiredSkills(person.id, assistant.id, id),
      room: () => pageRoom,
      used: (text) => {
        pageRoom = Math.max(0, pageRoom - Math.ceil(cost(text) / multiplier) * 4);
      },
      hide,
      save: savedOnce,
    });
    // A message that joined the task, or a group retry after another member spoke, continues
    // in a new row. The earlier calls stay in the conversation instead of run.tools.
    const earlierAttempts = before.filter(
      (row) =>
        task.has(row.id) ||
        (group && asked && row.seq > asked.seq && row.assistantId === run.assistantId && row.status === 'failed'),
    );
    const servers =
      run.choices.servers?.length &&
      serverRunTools({
        choices: run.choices.servers,
        writes: {
          secret: this.config.SECRETS_KEY,
          scope: run.chatId,
          uncertain: [...run.tools, ...earlierAttempts.flatMap((row) => row.tools)].flatMap(
            (call) => call.plugin?.uncertain ?? [],
          ),
        },
        skills: required,
        definitions: await this.plugins.toolDefinitions(run.choices.servers.map((each) => each.toolId)),
        account: (...args) => this.plugins.accountFor(person.id, assistant.id, ...args),
        program: ({ program, access }, name, options) => {
          if (!program) throw new Error('Not a program');
          return this.programs.connect(assistant.id, program, access.headers, name, options);
        },
        noted: (pluginId, error, of, account) =>
          this.accountNotices.noted(
            { userId: person.id, assistantId: assistant.id, groupId: run.groupId },
            pluginId,
            error && hide(error),
            of,
            account,
          ),
        allowLoopback: this.config.WEB_ALLOW_LOOPBACK === true,
        maxChars: () => Math.max(100, Math.floor(pageRoom / 4)),
        used: (text) => {
          pageRoom = Math.max(0, pageRoom - Math.ceil(cost(text) / multiplier) * 4);
        },
        secrets: serverSecrets,
        held: (question, call) => this.heldQuestion(run, question, call),
        keepView: (view) => this.plugins.keepView(run.id, view),
      });
    if (servers) run.closeServers = servers.close;
    const pluginTool = (name: string) => run.choices?.servers?.find((each) => each.name === name);
    const runTools: Record<string, RunTool> = {
      ...(run.choices.practice && practiceTools()),
      ...(askTool && { ask_assistant: askTool }),
      ...(group &&
        turn &&
        turn.room > 0 && {
          ask_member: askMemberTool({
            others: turn.others,
            waiting: turn.waiting,
            room: turn.room,
          }),
        }),
      ...(run.choices.aboutYou && {
        about_you_suggest: this.suggestions.tool({
          userId: person.id,
          assistantId: assistant.id,
          chatId: run.chatId,
          replyId: run.id,
          workflowId: run.workflowId,
        }),
      }),
      ...(run.choices.suggestPlugins &&
        this.pluginSuggestions.tools({
          userId: person.id,
          assistantId: assistant.id,
          reply: { id: run.id, workflowId: run.workflowId },
          fit: (text) => {
            const fitted = cutOutput(text, Math.max(1_000, Math.floor(pageRoom / 4)));
            pageRoom = Math.max(0, pageRoom - Math.ceil(cost(fitted) / multiplier) * 4);
            return fitted;
          },
        })),
      ...(run.choices.suggestSkills && {
        skill_suggest: this.skillSuggestions.tool({
          assistantId: assistant.id,
          replyId: run.id,
          workflowId: run.workflowId,
        }),
      }),
      ...memory?.tools,
      ...(run.choices.openWork && openWorkTools(this.openWork, assistant.id, person.id)),
      ...(run.choices.places && {
        ...placesTools(this.places, person.id, changeRestriction, run.id),
        current_location: locationTool(this.locationAsks, this.phones, {
          userId: person.id,
          assistant,
        }),
      }),
      ...(run.choices.skills && {
        load_skill: {
          beforeApproval: async (raw: unknown, callId: string) => {
            const { name, file } = raw as { name: string; file?: string };
            const line = run.choices?.skills?.lines.find((each) => each.name === name.trim());
            if (line && file === undefined) required.explicit(callId, line.id);
            return null;
          },
          ...loadSkillTool({
            lines: run.choices.skills.lines,
            load: (id) => this.plugins.skillFor(person.id, assistant.id, id),
            ...(run.choices.computer && {
              copy: (name, version, files, signal, show) =>
                copySkillFiles(this.computers, assistant.id, name, version, files, signal, show),
            }),
            ...(run.choices.noComputer && { noComputer: run.choices.noComputer }),
            maxChars: () => Math.max(100, Math.floor(pageRoom / 4)),
            room: () => pageRoom,
            used: (text) => {
              pageRoom = Math.max(0, pageRoom - Math.ceil(cost(text) / multiplier) * 4);
            },
          }),
        },
      }),
      ...(servers && servers.tools),
      ...(run.choices.reminderAt && {
        routine: routineTool(
          this.routines,
          {
            userId: person.id,
            assistantId: assistant.id,
            groupId: run.groupId,
            replyId: run.id,
            workflowId: run.workflowId,
            sentAt: new Date(run.choices.reminderAt),
            timeZone: zone,
            listBudget: () => pageRoom,
            pluginTool,
            ...(this.config.WEB_ADDRESS_RULE !== 'off' && {
              allowedPage: (url: string) => this.allowedAddress(run, url),
            }),
          },
          changeRestriction,
          Boolean(run.choices.places),
          (name, input, call) => {
            const ask = (servers && pluginTool(name)?.readOnly && servers.own[name]?.approval?.(input, call)) || null;
            return ask && { ...ask, as: name };
          },
          servers ? { own: servers.own, required } : undefined,
        ),
      }),
      ...webTools({
        settings: searchSettings,
        references: recent?.addresses,
        maxChars: () => Math.max(100, Math.floor(pageRoom / 4)),
        // Charged by what the part counts, at four characters a token: text that counts more per character costs more.
        used: (text) => {
          pageRoom = Math.max(0, pageRoom - Math.ceil(cost(text) / multiplier) * 4);
        },
        ...(this.config.WEB_ADDRESS_RULE !== 'off' && { allowed: (url: string) => this.allowedAddress(run, url) }),
        allowAddress: this.config.WEB_ALLOW_LOOPBACK ? (address) => address === '127.0.0.1' : undefined,
      }),
      ...(run.choices.vault &&
        (await this.vault.tools({
          userId: person.id,
          spaceId: space.id,
          assistantId: assistant.id,
          assistantName: assistant.name,
          maxChars: () => Math.max(100, Math.floor(pageRoom / 4)),
          used: (text) => {
            pageRoom = Math.max(0, pageRoom - Math.ceil(cost(text) / multiplier) * 4);
          },
          allowAddress: this.config.WEB_ALLOW_LOOPBACK ? (address) => address === '127.0.0.1' : undefined,
          replyId: run.id,
          allows: run.choices.vaultAllows,
          computer: Boolean(run.choices.computer),
        }))),
      ...(run.choices.noComputer === 'off' && { computer_offer: computerOfferTool() }),
      ...(run.choices.computer &&
        computerTools({
          ...(run.choices.vault && {
            logins: await this.vault.logins({
              userId: person.id,
              spaceId: space.id,
              assistantId: assistant.id,
              assistantName: assistant.name,
              hide: vaultHide,
              replyId: run.id,
              allows: run.choices.vaultAllows,
            }),
          }),
          computers: this.computers,
          assistantId: assistant.id,
          ...(run.choices.writeFiles && {
            files: {
              receive: (content) => this.files.receive(content),
              deliver: (name, received, description, replaces) =>
                this.files.deliver(person.id, filesOf(run), name, received, description, writer, replaces),
            },
          }),
          ...(run.choices.fileTools && {
            fromFiles: async (id) => {
              const row = await this.files.row(person.id, id, filesOf(run)).catch(() => null);
              return (
                row && {
                  name: shownName(row),
                  open: async () => {
                    const { row: now, size, content } = await this.files.original(person.id, id);
                    return { name: shownName(now), size, content };
                  },
                  taken: async () =>
                    void (await this.db.update(files).set({ lastUsedAt: new Date() }).where(eq(files.id, id))),
                }
              );
            },
          }),
          payments: this.payments.book(space.id, assistant.id),
          jobs: {
            started: (job) =>
              this.jobs.started({ ...job, userId: person.id, assistantId: assistant.id, replyId: run.id }),
            list: () => this.jobs.list(assistant.id),
            read: (job) => this.jobs.read(job),
            stop: (job) => this.endJob(job),
          },
          workflowId: run.workflowId,
          maxChars: () => Math.max(100, Math.floor(pageRoom / 4)),
          used: (text) => {
            pageRoom = Math.max(0, pageRoom - Math.ceil(cost(text) / multiplier) * 4);
          },
          hide,
          // Where the vault's tools are offered, commands get its variables.
          ...(run.choices.vault && {
            env: async () => {
              const env = await this.vault.commandEnv(person.id, space.id, assistant.id);
              vaultHide.add(Object.values(env));
              return env;
            },
          }),
          ...(run.images?.sees &&
            run.images.tools && {
              screen: {
                save: async (png, width, height) => {
                  const [row] = await this.db
                    .insert(screenPictures)
                    .values({ messageId: run.id, data: png, width, height })
                    .returning({ id: screenPictures.id });
                  if (!row) throw new Error('The picture of the screen was not kept');
                  return row.id;
                },
              },
            }),
        })),
      ...(run.choices.writeFiles &&
        fileWriteTool({
          userId: person.id,
          owner: filesOf(run),
          writer,
          files: this.files,
          computer: Boolean(run.choices.computer),
        })),
      ...(run.choices.pictures &&
        imageTool({
          userId: person.id,
          owner: filesOf(run),
          writer,
          files: this.files,
          change: true,
          already: run.tools.filter((call) => call.name === 'generate_image' && call.status === 'done').length,
          make: (request, signal) =>
            this.ai.makePicture(request, signal, {
              kind: 'image',
              userId: person.id,
              assistantId: assistant.id,
              chatId: run.chatId,
              messageId: run.id,
              attempt: run.attempt,
            }),
        })),
      ...(run.choices.videos &&
        videoTool({
          userId: person.id,
          owner: filesOf(run),
          files: this.files,
          start: async (job, request, signal) => {
            // Names the call once: a step that DBOS runs again after a restart finds the video that it started.
            const id = `${run.workflowId}:${job.callId}`;
            const { id: replyId, attempt } = run;
            const row = { ...job, id, userId: person.id, assistantId: assistant.id, replyId, attempt };
            return { id, state: await this.videos.start(row, request, signal) };
          },
        })),
      ...(run.choices.fileTools &&
        fileTools({
          userId: person.id,
          owner: filesOf(run),
          writer,
          files: this.files,
          images: run.images,
          // A PDF as itself counts as its pages do, and fits when that leaves the page reads' room (in tokens).
          pdf: {
            tool: run.pdf.tool,
            cost: (pages) => pdfCost(pages, cost),
            fits: (tokens) => tokens <= (pageRoom / 4) * multiplier,
          },
          maxChars: () => Math.max(100, Math.floor(pageRoom / 4)),
          used: (text) => {
            pageRoom = Math.max(0, pageRoom - Math.ceil(cost(text) / multiplier) * 4);
          },
          // The part read, kept with the reply's try, once: a replayed step does not run again.
          record: async (callId, row, start, end, form) => {
            if (!callId) return;
            // A PDF as itself, or pictures of its pages, are charged against the page reads' room too.
            if (form === 'pdf')
              pageRoom = Math.max(
                0,
                pageRoom - Math.ceil(pdfCost((await this.files.pdfText(row)).pages, cost) / multiplier) * 4,
              );
            await this.db.transaction(async (tx) => {
              await tx
                .insert(fileReads)
                .values({
                  messageId: run.id,
                  workflowId: run.workflowId,
                  callId,
                  fileId: row.id,
                  name: shownName(row),
                  start,
                  end,
                  form: form ?? null,
                })
                .onConflictDoUpdate({
                  target: [fileReads.messageId, fileReads.workflowId, fileReads.callId],
                  set: {
                    fileId: row.id,
                    name: shownName(row),
                    start,
                    end,
                    form: form ?? null,
                    leftViewAt: null,
                    createdAt: new Date(),
                  },
                });
              await tx.update(files).set({ lastUsedAt: new Date() }).where(eq(files.id, row.id));
            });
            await this.files.refreshUnused(run.userId, filesOf(run));
          },
        })),
    };
    if (memory?.kind === 'advanced')
      run.learn = {
        assistantId: assistant.id,
        userId: person.id,
        replyId: run.id,
        attempt: run.attempt,
        recalled,
        stamp: (at) => stampOf(at, zone),
      };
    const usedComputer = before.some((row) =>
      (row.tools as ToolCall[]).some(
        (call) => call.status === 'done' && /^(browser_|screen_|file_to_computer|computer_(?!offer))/.test(call.name),
      ),
    );
    const instructions = (withTools: boolean, summaryText: string) =>
      instructionsFor({
        assistant: {
          name: assistant.name,
          personality: assistant.personality as Personality | null,
          instructions: assistant.instructions,
        },
        person: firstName,
        space: space.name,
        aboutYou: person.aboutYou,
        spaceAboutYou: space.aboutYou,
        now: new Date(),
        zone,
        // The request without tools has no web either.
        web: withTools,
        search: searchSettings !== null,
        vault: withTools && Boolean(run.choices?.vault),
        files: withTools && Boolean(run.choices?.fileTools) && (group ? 'group' : true),
        writeFiles: withTools && Boolean(run.choices?.writeFiles) && (group ? 'group' : true),
        pictures: withTools && Boolean(run.choices?.pictures),
        videos: withTools && Boolean(run.choices?.videos),
        computer:
          withTools && Boolean(run.choices?.computer) && (run.images?.sees && run.images.tools ? 'screen' : true),
        computerOffer: withTools && run.choices?.noComputer === 'off' && (usedComputer ? 'used' : true),
        computerRestricted: this.computers.restricted,
        routines: withTools && Boolean(run.choices?.reminderAt),
        // With the plugins it may suggest, with Suggestions on. In a group, only the last member that the message was
        // given to, so that a message brings one such question at most.
        offerRoutines:
          Boolean(run.choices?.suggestPlugins) && (!group || Boolean(turn?.named && turn.waiting.length === 0)),
        places: withTools && Boolean(run.choices?.places),
        aboutYouSuggest: Boolean(run.choices?.aboutYou) && withTools,
        connected: withTools && Boolean(servers),
        suggestPlugins: Boolean(run.choices?.suggestPlugins) && withTools,
        ...(withTools && run.choices?.suggestSkills && { suggestSkills: run.choices.suggestSkills }),
        ...(team &&
          withTools && {
            team: teamLabels(team).map((name, index) => ({ name, about: team[index]?.about ?? '' })),
          }),
        ...(run.choices?.openWork && { openWork: { canChange: withTools, items: run.choices.openWork } }),
        ...(withTools && run.choices?.skills && { skills: run.choices.skills }),
        ...(group && {
          group: {
            name: group.name,
            purpose: group.purpose,
            others: [...group.names].filter(([id]) => id !== assistant.id).map(([, name]) => name),
            ...(turn && {
              ask: withTools && turn.room > 0,
              after: turn.waiting.flatMap((id) => turn.others.find((member) => member.id === id)?.label ?? []),
              last: turn.last,
              askedBy: turn.askedBy,
              named: turn.named,
            }),
          },
        }),
        addressRule: this.config.WEB_ADDRESS_RULE !== 'off',
        ...(summary &&
          summaryText && {
            summary: { text: summaryText, from: dayOf(summary.periodStart, zone), to: dayOf(summary.periodEnd, zone) },
          }),
        ...(memory && {
          memory:
            memory.kind === 'basic'
              ? {
                  kind: 'basic' as const,
                  notes: memory.notes,
                  used: `${charsOf(memory.notes.trim())} of ${NOTES_MAX_CHARS} characters`,
                  canSave: withTools,
                }
              : { kind: 'advanced' as const, canSave: withTools },
        }),
      });
    let toolsText = toolsTextOf(runTools);
    // The facts that fit go with the person's newest message inside <memory>, and stay with it: the block is stored on the
    // message once, and every later request sends that message again unchanged, so that the provider's cache of the
    // conversation holds. Only the facts not already in a block that is sent; no block in Basic or Off.
    // The block of the person's newest message: `stored` when an earlier try of the reply decided it, else decided here
    // from the recall (`decide`). Either gives way to the room (fewer facts, then none); the blocks of earlier
    // messages are sent as they are.
    // Not in a group, where several members answer one message, each with its own memory: there a member's facts go
    // in its own request only.
    const own = advanced && !legacyRecall && !group && asked !== undefined;
    const stored = own ? (asked.memory ?? null) : null;
    const decide = own && stored === null;
    let candidates: Fact[] = stored ? stored.facts : decide ? recalled : [];
    const newBlock = (facts: Fact[]) => recallBlock(firstName, facts.map(factLine));
    const withMemory = (row: (typeof before)[number], text: string) => {
      const block = advanced && row.role === 'user' && !(own && row.id === asked?.id) ? row.memory?.block : '';
      return block ? `${text}\n\n${block}` : text;
    };
    // Written only while this try of the reply is the one being written (a stopped one writes nothing).
    const writeOwn = async (value: StoredRecall, over: boolean) => {
      if (!asked) return false;
      const rows = await this.db
        .update(messages)
        .set({ memory: value })
        .where(
          and(
            eq(messages.id, asked.id),
            over ? undefined : isNull(messages.memory),
            sql`exists (select 1 from messages reply where reply.id = ${run.id} and reply.attempt = ${run.attempt} and reply.status = 'streaming')`,
          ),
        )
        .returning({ id: messages.id });
      return rows.length > 0 && !run.ended;
    };
    // In this request only: the facts of a reply begun on an older build, and Try again's notice.
    // Try again keeps the earlier attempt's card for About you: the reply has had its one.
    const kept = run.from ? undefined : run.tools.find((call) => call.aboutYou && initialCallIds.includes(call.id));
    const cardKept = kept?.aboutYou
      ? `A card for About you from the earlier attempt stays in this reply ("${kept.aboutYou.content}"): ${outcome(kept)} Do not suggest again in this reply.${kept.aboutYou.kept ? ' Its line is kept already: do not save it with remember.' : ''}`
      : null;
    const keptPlugin = run.from
      ? undefined
      : run.tools.find((call) => call.pluginSuggestion && initialCallIds.includes(call.id));
    const pluginKept =
      keptPlugin &&
      `A card for a plugin from the earlier attempt stays in this reply: ${outcome(keptPlugin)} Do not suggest again in this reply.`;
    const keptSkill = run.from
      ? undefined
      : run.tools.find((call) => call.skillSuggestion && initialCallIds.includes(call.id));
    const skillKept =
      keptSkill &&
      `A card for a skill from the earlier attempt stays in this reply: ${outcome(keptSkill)} Do not suggest one again in this reply.`;
    const block = [
      legacyRecall || (advanced && group) ? newBlock(recalled) : '',
      retry,
      askedAgain,
      cardKept,
      pluginKept,
      skillKept,
    ]
      .filter(Boolean)
      .join('\n\n');
    // The person's attached files: their content in their messages while in view, a reference line afterwards.
    const attached = await this.attachedFiles(
      run,
      before.filter((row) => !row.routine),
      answered,
      task,
      Math.max(0, room - cost(instructions(true, '')) - cost(toolsText) - TOOL_ROOM),
      cost,
    );
    taskHasAttachment = before.some(
      (row) => (row.seq > answered || row.seq >= requestSeq) && row.role === 'user' && attached.texts.has(row.id),
    );
    // While a file is in view, OpenAI's own search reads only pages it already holds (the owner's decision). It follows
    // the saved choice, so a recovered reply searches as the first try did, also after a file was deleted.
    if ((attached.inView || run.choices.fileTools) && ownSearch)
      ownSearch = await this.ai.ownSearchFor(run.model.ref, run.effort.callsPerTurn, true, true).catch(() => null);
    // The steps of the task's earlier replies, with the parts of files they read read again.
    const taskSteps = new Map<string, SavedStep[]>();
    for (const row of before)
      if (task.has(row.id)) {
        const steps = (row.continuation as Continuation | null)?.steps;
        if (steps) taskSteps.set(row.id, await this.readSteps(run, steps, cost, undone, cards, suggested, skillCards));
      }
    const saved = before.map((row) => {
      const steps = taskSteps.get(row.id);
      // What "@Name" asked goes with the person's message as words, which every model and provider reads.
      // At most an eighth of the room, so that it never makes the message too long for a small model.
      const direct =
        run.direct && row.id === asked?.id
          ? `\n\n${directText(run.direct, firstName, Math.max(500, Math.floor(room / 2)))}`
          : '';
      const file = attached.texts.get(row.id);
      const reads = attached.reads.get(row.id);
      const images = attached.images.get(row.id);
      const readImages = attached.readImages.get(row.id);
      const documents = attached.documents.get(row.id);
      const readDocuments = attached.readDocuments.get(row.id);
      return {
        ...row,
        tools: row.tools.map((call) => ({ ...call, summary: outcome(call) })),
        text: withMemory(
          row,
          (row.spokenAt ? `${spokenNote(row.spokenAt, zone)}\n` : '') +
            (file !== undefined ? withFile(file, row.text) : row.text) +
            direct,
        ),
        ...(reads && { results: reads }),
        ...(images && { images }),
        ...(readImages && { resultImages: readImages }),
        ...(documents && { documents }),
        ...(readDocuments && { resultDocuments: readDocuments }),
        ...(row.seq === recent?.seq && { webReferences: recent.note }),
        ...(steps && { steps }),
        ...((row.role === 'user' || answersNotice(row)) && row.seq > answered && { required: true }),
      };
    });
    const offered = new Set(Object.keys(runTools));
    // What each turn costs as it is sent: its text, its calls and the message around it, and its pictures by their
    // pixels. One count for the fitting, the check and the estimate.
    const pictures = (images: ImageRef[] | undefined) =>
      (images ?? []).reduce((sum, each) => sum + imageTokens(each), 0);
    // A PDF as itself counts what its reference says, never as a picture.
    const documentsCost = (documents: PdfRef[] | undefined) =>
      (documents ?? []).reduce((sum, each) => sum + each.cost, 0);
    const turnCost = (turn: ChatTurn, of: (text: string) => number, withPictures = true) =>
      of(turn.content) +
      PER_MESSAGE +
      (turn.role === 'user' && withPictures ? pictures(turn.images) + documentsCost(turn.documents) : 0) +
      (turn.role === 'assistant' ? (turn.tools ?? []) : []).reduce(
        (sum, call) =>
          sum +
          of(`${call.name}${call.result}${call.input === undefined ? '' : JSON.stringify(call.input)}`) +
          (withPictures ? pictures(call.images) + documentsCost(call.documents) : 0),
        0,
      );
    // The person's newest message is always sent, with its memory block; `reserve` holds room for a new block until it
    // is decided.
    let reserve = 0;
    const mandatoryOf = () =>
      conversationOf(saved, zone, 0, offered, cost, PER_MESSAGE).reduce(
        (sum, turn) => sum + turnCost(turn, cost),
        cost(block) + reserve,
      );
    let mandatory = mandatoryOf();
    // Keep going: the reply's own steps so far, then the line that asks it to go on. They take at most half of what is
    // left: what the oldest calls gave is left out first, then the oldest steps.
    const going: ChatTurn[] = [];
    if (run.from) {
      for (const step of await this.readSteps(run, run.from.steps, cost, undone, cards, suggested, skillCards))
        going.push({
          role: 'assistant',
          content: step.text,
          ...(step.calls.length > 0 && {
            tools: step.calls.map((call) => ({
              name: call.name,
              input: call.input,
              result: call.documents?.[0]
                ? pdfResult(call.documents[0].name)
                : call.images?.[0] && call.images[0].page === undefined
                  ? photoResult(call.images[0].name)
                  : JSON.stringify(
                      call.output && typeof call.output === 'object' && 'output' in call.output
                        ? (call.output as ToolOutcome).output
                        : call.output,
                    ),
              ...(call.images && { images: call.images }),
              ...(call.documents && { documents: call.documents }),
            })),
          }),
        });
      // The step with the missing response can be too old to fit. Keep its warning beside the request to resume.
      going.push({ role: 'user', content: [uncertainNote(run.from.tools), KEEP_GOING].filter(Boolean).join('\n') });
    }
    // First fit without chat_search: the tool should not itself push the first message out of view.
    const base = cost(instructions(true, ''));
    // The newest message's block takes at most the room left once what must be sent is in: the last facts give way
    // first. The two characters that join it to its message count too.
    const blockCost = (facts: Fact[]) => (facts.length > 0 ? cost(`\n\n${newBlock(facts)}`) : 0);
    // Refused before the facts give way: a message keeps those saved with it.
    if (base + cost(toolsText) + mandatory > room && !replay)
      throw new AiError('context', messageTooLong(run.model.ref.model));
    if (!replay) candidates = recallThatFits(candidates, newBlock, room - base - cost(toolsText) - mandatory, cost);
    const entry = asked && saved.find((each) => each.id === asked.id);
    if (stored && entry) {
      // Decided by an earlier try: sent as it was, unless the room is now smaller.
      const block = candidates.length === stored.facts.length ? stored.block : newBlock(candidates);
      if (block !== stored.block) await writeOwn({ block, facts: candidates }, true);
      if (block) entry.text = `${entry.text}\n\n${block}`;
    } else reserve = blockCost(candidates);
    mandatory = mandatoryOf();
    const fit = (rows = saved) => {
      const fixed = base + cost(toolsText);
      if (fixed + mandatory > room && !replay) throw new AiError('context', messageTooLong(run.model.ref.model));
      // A summary gives way to the newest messages, and takes at most a quarter of the room.
      const summaryText = summary
        ? newestLines(summary.text, Math.min(summaryBudget(room), room - fixed - mandatory - TOOL_ROOM), cost)
        : '';
      const system = instructions(true, summaryText);
      const left = room - cost(system) - cost(toolsText) - cost(block) - reserve - TOOL_ROOM;
      const goingCost = () => going.reduce((sum, turn) => sum + turnCost(turn, cost), 0);
      for (const turn of going) {
        if (goingCost() <= left / 2) break;
        if (turn.role === 'assistant')
          for (const call of turn.tools ?? []) {
            call.result = LEFT_OUT;
            call.images = undefined;
            call.documents = undefined;
          }
      }
      while (going.length > 1 && goingCost() > left / 2) going.shift();
      const fitted = fitConversation(rows, zone, left - goingCost(), offered, cost, PER_MESSAGE);
      return { ...fitted, system, summaryText, left };
    };
    const mode = memory?.kind ?? 'off';
    let fitted = fit();
    let search: SearchScope | null = null;
    if (assistant.chatSearch !== 'off' && (summary || fitted.throughSeq)) {
      const scope = {
        userId: person.id,
        assistantId: assistant.id,
        chatId: run.chatId,
        throughSeq: 0,
        zone,
        memoryOff: mode === 'off',
        ...(group && { names: Object.fromEntries(group.names) }),
      };
      const withSearch = `${toolsText}\n${toolsTextOf({ chat_search: this.search.tool(scope) })}`;
      // Do not fail an otherwise valid reply just to include an optional tool.
      if (base + cost(withSearch) + mandatory <= room) {
        toolsText = withSearch;
        offered.add('chat_search');
        fitted = fit();
        search = { ...scope, throughSeq: fitted.throughSeq || summary?.throughSeq || 0 };
      }
    }
    if (decide && asked) {
      // Compared with the blocks of the messages that are really sent: a fact whose newest copy there has the same
      // content and kind is left out; a changed fact is shown again.
      const shown = new Map<string, string>();
      for (const row of before)
        if (row.role === 'user' && row.memory && fitted.sent.has(row.seq))
          for (const fact of row.memory.facts) shown.set(fact.id, `${fact.kind}:${fact.content}`);
      const fresh = candidates.filter((fact) => shown.get(fact.id) !== `${fact.kind}:${fact.content}`);
      const decided: StoredRecall = {
        block: newBlock(fresh),
        facts: fresh.map(({ id, content, kind }) => ({ id, content, kind })),
      };
      // Written once, before the request is sent: a recovered reply, Keep going and Try again find it on the message.
      await writeOwn(decided, false);
      const [row] = await this.db.select({ memory: messages.memory }).from(messages).where(eq(messages.id, asked.id));
      const kept = row?.memory;
      if (entry && kept?.block) entry.text = `${entry.text}\n\n${kept.block}`;
      reserve = 0;
      mandatory = mandatoryOf();
      // The history stays as it was selected: the room the block did not take brings no older message back, whose
      // facts the block may already hold.
      const selected = fitted;
      fitted = { ...fit(saved.filter((each) => selected.sent.has(each.seq))), throughSeq: selected.throughSeq };
      fitted.sent = selected.sent;
    }
    const { turns: conversation, system, summaryText, left } = fitted;
    // A group's members leave out more or less, each for its own model's room: the most counts, for the index they share.
    if (group ? fitted.throughSeq > searchThrough : fitted.throughSeq !== searchThrough)
      await this.db.update(chats).set({ searchThrough: fitted.throughSeq }).where(eq(chats.id, run.chatId));
    if (assistant.chatSearch === 'semantic' && mode === 'advanced' && (summary || fitted.throughSeq))
      this.search.schedule(run.chatId);
    // In a group, the member whose reply this is; memory has no part in a group's summary.
    run.summary = {
      chatId: run.chatId,
      userId: person.id,
      assistantId: assistant.id,
      assistant: assistant.name,
      person: firstName,
      zone,
      replyId: run.id,
      replySeq: run.seq,
      attempt: run.attempt,
      room,
      fixed: cost(system) + cost(toolsText),
      multiplier,
      memory: group ? 'off' : mode,
      ...(group && { group }),
    };
    conversation.push(...going);
    // The page reads together may take half of what is left once the conversation is in, in characters at this count.
    const leftAfter = left + TOOL_ROOM - conversation.reduce((sum, turn) => sum + turnCost(turn, cost), 0);
    const forPages = pagesOf(leftAfter, 0, multiplier);
    pageRoom = forPages;
    const last = conversation.at(-1);
    if (block && last?.role === 'user') last.content = `${last.content}\n\n${block}`;
    // Yana's own count of the text sent, before any multiplier, for the usage row and the next multiplier; the pictures
    // apart (the newest IMAGES_IN_VIEW, as many as go), never multiplied nor calibrated.
    const raw =
      rawTokens(system) +
      rawTokens(toolsText) +
      conversation.reduce((sum, turn) => sum + turnCost(turn, rawTokens, false), 0);
    const sentPictures = pictures(
      conversation
        .flatMap((turn) =>
          turn.role === 'user' ? (turn.images ?? []) : (turn.tools ?? []).flatMap((call) => call.images ?? []),
        )
        .slice(-IMAGES_IN_VIEW),
    );
    // PDFs as themselves: what they count, as they are sent (the newest PDFS_IN_VIEW within PDF_BYTES_IN_VIEW; the
    // others as their reference line). A request with one is left out of the calibration.
    const sentDocuments = documentsSent(
      conversation.flatMap((turn) =>
        turn.role === 'user' ? (turn.documents ?? []) : (turn.tools ?? []).flatMap((call) => call.documents ?? []),
      ),
      (pdf) => cost(fileReference(pdf.name, false, pdf.fileId, true)),
    );
    return {
      system,
      systemWithoutTools: instructions(false, summaryText),
      search,
      runTools,
      hide,
      maxSteps: MAX_STEPS,
      // With a file that goes only in part, a server that refuses tools is not asked again without them.
      ...(attached.partial && { withoutTools: false as const, toolsRefused: TOOLS_NEEDED }),
      messages: conversation,
      durable: withSkillContext(required),
      // The pictures that the messages and the tools' results name, read as the request is sent; at most
      // IMAGES_IN_VIEW in each call, also with the pictures that the reply reads.
      images: (file: ImageRef | PdfRef) => this.loadFile(run, file),
      imageLimit: {
        max: IMAGES_IN_VIEW,
        pdfs: PDFS_IN_VIEW,
        pdfBytes: PDF_BYTES_IN_VIEW,
        screens: SCREENS_IN_VIEW,
        reference: notCarried,
      },
      // A request that ended the reply (Stop, no answer): no other model call.
      stopNow: () => run.stopNow,
      ...(run.checked && { callIds: initialCallIds }),
      ...(run.goesOn && { goOn: GO_ON }),
      // After each step that called tools: whether the person's messages wait to join, saved once as a step.
      ...(run.boundaries && {
        // In a group a message that waits joins the turn when the reply ends, not the reply at a step.
        boundary: (steps: number) =>
          savedOnce(`boundary:${steps}`, async () => (run.groupId ? false : this.waiting(run))),
      }),
      // The engines' search stays ready for a route that refuses the AI's own.
      ...(ownSearch && { ownSearch: { tools: ownSearch, replaces: ['web_search'] } }),
      effort: {
        ...run.effort,
        lastLine: LAST_LINE,
        failed: toolFailed,
        repeatsByResult: REPEATS_BY_RESULT,
      },
      maxOutputTokens: outputShare(effective, run.model.maxOutput),
      // Each later call of the reply is fitted again with what the tools gave back.
      // Rebuilt for a saved request: its later calls are not fitted to a window learned smaller since, before their saved
      // steps (the provider refuses one that is too long, inside its step, and the reply ends as usual).
      fit: {
        room: replay ? Number.POSITIVE_INFINITY : room - cost(toolsText),
        size: cost,
        shorter: instructions(true, ''),
        // Once the provider has counted the first call, the calls after it go by that count when it is lower. Not after a
        // refusal (`window` is smaller then), nor with a PDF as itself, whose cost is a rough one.
        ...(!replay &&
          window >= run.model.window &&
          sentDocuments === 0 && {
            counted: (input: number) => {
              const real = multiplierOf({ estimate: raw, input: input - sentPictures });
              if (real >= multiplier && !hopeful) return null;
              // The page reads too may take half of what is really left.
              pageRoom = Math.max(0, pageRoom + pagesOf(room - sentPictures, raw, real) - forPages);
              const size = (text: string) => Math.ceil(rawTokens(text) * real);
              return { room: room - size(toolsText), size };
            },
          }),
      },
      estimate: raw,
      pictures: sentPictures,
      documents: sentDocuments,
      counted: Math.ceil(raw * multiplier) + sentPictures + sentDocuments,
    };
  }

  // The provider's count of the newest reply's first call in this chat on this model, with Yana's estimate of it. A chat
  // without one starts with the model's count in another chat, never above UNCALIBRATED.
  async multiplier(chatId: string, ref: ModelRef, db: Reader = this.db) {
    const own = await this.ai.countOf(ref, db, chatId);
    return own ? multiplierOf(own) : this.ai.multiplierOn(ref, db);
  }

  // The address that a page read opens for the one the model asked for, or null: only an address that the person
  // wrote in this chat, that a search returned or that a page read ended at. The saved messages are read once, at the
  // reply's first page read; what the reply's own searches and page reads gave so far is added at each one.
  private async allowedAddress(run: Run, asked: string): Promise<string | null> {
    run.addresses ??= this.savedAddresses(run);
    const addresses = await run.addresses;
    for (const call of [...run.tools, ...run.outcomes.values()])
      for (const address of openable(call)) addresses.add(address);
    for (const source of run.sources) addresses.add(source.url);
    return addresses.find(asked);
  }

  // The addresses in the chat's messages before the reply, also those before a summary: what the person wrote, what
  // the searches of earlier replies returned, the pages they read, and the pages the AI's own search cited. Never
  // the words of a reply, a summary or a page.
  private async savedAddresses(run: { chatId: string; seq: number }): Promise<AllowedAddresses> {
    const addresses = new AllowedAddresses();
    const before = and(eq(messages.chatId, run.chatId), lt(messages.seq, run.seq));
    const said = await this.db
      .select({ text: messages.text })
      .from(messages)
      .where(and(before, eq(messages.role, 'user'), sql`${messages.text} ~ ${MAY_HOLD_ADDRESS}`))
      .orderBy(asc(messages.seq));
    for (const { text } of said) for (const address of addressesIn(text)) addresses.add(address);
    const replies = await this.db
      .select({ tools: messages.tools, sources: messages.sources })
      .from(messages)
      .where(
        and(
          before,
          eq(messages.role, 'assistant'),
          sql`(jsonb_array_length(${messages.tools}) > 0 or jsonb_array_length(${messages.sources}) > 0)`,
        ),
      )
      .orderBy(asc(messages.seq));
    for (const reply of replies) {
      for (const call of reply.tools as ToolCall[]) for (const address of openable(call)) addresses.add(address);
      for (const source of reply.sources as { url: string }[]) addresses.add(source.url);
    }
    return addresses;
  }

  // The files in this reply's view, as its request carries them: attachments on the person's messages, and the parts
  // that earlier replies read with file_read. Which stay in view and which leave is decided once, in the reply's
  // workflow, so a recovered reply makes the same choice; leaving is stored for good. Those of the messages this reply
  // answers always stay; the others share half of what is left, newest first, and the rest are sent as their reference
  // line (an attachment) or their summary line (a read) this time.
  private async attachedFiles(
    run: Run,
    before: (MessageRow & { said?: true })[],
    answered: number,
    task: Set<string>,
    room: number,
    cost: (text: string) => number,
  ): Promise<{
    texts: Map<string, string>;
    reads: Map<string, Record<string, string>>;
    images: Map<string, ImageRef[]>;
    readImages: Map<string, Record<string, ImageRef[]>>;
    documents: Map<string, PdfRef[]>;
    readDocuments: Map<string, Record<string, PdfRef>>;
    inView: boolean;
    partial: boolean;
  }> {
    const texts = new Map<string, string>();
    const reads = new Map<string, Record<string, string>>();
    const images = new Map<string, ImageRef[]>();
    const readImages = new Map<string, Record<string, ImageRef[]>>();
    const documents = new Map<string, PdfRef[]>();
    const readDocuments = new Map<string, Record<string, PdfRef>>();
    // The model that writes this reply, for the next reply's check of a change.
    const model = `${run.model.ref.connectionId}:${run.model.ref.model}`;
    await this.db.update(messages).set({ model }).where(eq(messages.id, run.id));
    const people = before.filter((row) => row.role === 'user').map((row) => row.id);
    const replies = before.filter((row) => row.role === 'assistant');
    const attached =
      people.length === 0
        ? []
        : await this.db.select().from(messageFiles).where(inArray(messageFiles.messageId, people));
    // The files that earlier replies took to a computer, by the call's line: this assistant's, or another member's of
    // its group (whose replies come here as words alone, without their calls).
    const others = before.flatMap((row) => (row.said ? [row.id] : []));
    const theirs =
      others.length === 0 || attached.length === 0
        ? []
        : await this.db.select({ tools: messages.tools }).from(messages).where(inArray(messages.id, others));
    const tookIn = (rows: { tools: unknown }[]) =>
      rows.flatMap((row) =>
        (row.tools as ToolCall[]).flatMap((call) =>
          call.name === 'file_to_computer' && call.status === 'done' ? [call.summary] : [],
        ),
      );
    const taken = new Map<string, 'own' | 'other'>([
      ...tookIn(theirs).map((line) => [line, 'other'] as const),
      ...tookIn(replies).map((line) => [line, 'own'] as const),
    ]);
    // Reads of the calls that each reply shows now: Keep going keeps its calls (in a new workflow), Try again clears
    // them. When one call id was read by several workflows, the newest counts.
    const shown = new Map(
      replies.map((row) => [
        row.id,
        new Map(
          (row.tools as ToolCall[])
            .filter((call) => call.name === 'file_read' && call.status === 'done' && call.file?.id)
            .map((call) => [call.id, call.file?.id]),
        ),
      ]),
    );
    const readRows = (
      replies.length === 0
        ? []
        : await this.db
            .select()
            .from(fileReads)
            .where(
              inArray(
                fileReads.messageId,
                replies.map((row) => row.id),
              ),
            )
    )
      .filter((row) => row.fileId !== null && shown.get(row.messageId)?.get(row.callId) === row.fileId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .filter(
        (row, index, all) =>
          all.findIndex((each) => each.messageId === row.messageId && each.callId === row.callId) === index,
      );
    const seqOf = new Map(before.map((row) => [row.id, row.seq]));
    const readId = (row: { messageId: string; workflowId: string; callId: string }) =>
      `read|${row.messageId}|${row.workflowId}|${row.callId}`;
    const occurrences: (Occurrence & {
      start: number;
      end: number | null;
      callId?: string;
      messageId: string;
      order: number;
      position?: number;
      included?: boolean;
      form?: string | null;
    })[] = [
      // The first file of a message keeps the message's id, as before there were several, so that a reply saved then
      // recovers with the same choice.
      ...attached.map((row) => ({
        id: row.position === 0 ? row.messageId : `${row.messageId}:${row.position}`,
        messageId: row.messageId,
        position: row.position,
        included: row.included,
        seq: seqOf.get(row.messageId) ?? 0,
        fileId: row.fileId,
        name: row.name,
        left: row.leftViewAt !== null,
        start: 0,
        end: row.end,
        form: row.form,
        order: -row.position,
      })),
      ...readRows.map((row) => ({
        id: readId(row),
        messageId: row.messageId,
        callId: row.callId,
        seq: seqOf.get(row.messageId) ?? 0,
        fileId: row.fileId,
        name: row.name,
        left: row.leftViewAt !== null,
        start: row.start,
        end: row.end,
        form: row.form,
        order: row.createdAt.getTime(),
      })),
    ];
    // A workflow that began on a build without files takes no such step, so that it recovers as it was saved.
    if (run.fileStep === false)
      return { texts, reads, images, readImages, documents, readDocuments, inView: false, partial: false };
    // Otherwise always a step, also with no file, so that a recovered reply takes its steps in the same order.
    run.files ??= await savedOnce('files', async () => {
      if (occurrences.length === 0) return { kept: [], leaving: [] };
      const previous = before.findLast((row) => row.role === 'assistant' && row.id !== run.id && row.endedAt);
      const newest = before.findLast((row) => row.role === 'user' && !('said' in row) && row.seq > answered);
      // In a group the chat was quiet since the last reply of any member, not only of this one.
      const last = run.groupId
        ? before.findLast((row) => row.id !== run.id && row.assistantId && row.endedAt)
        : previous;
      const decided = inView(occurrences, {
        answered,
        replies: exchangesOf(before, run.id, task),
        quiet: Boolean(last?.endedAt && newest && newest.createdAt.getTime() - last.endedAt.getTime() >= QUIET_MS),
        modelChanged: Boolean(previous?.model && previous.model !== model),
      });
      await this.leave(decided.leaving);
      return decided;
    });
    const kept = new Set(run.files.kept);
    // The attached files that Yana cannot read, as they are now, with their sizes.
    const named = attached.flatMap((row) => (row.fileId && !row.included ? [row.fileId] : []));
    const unread = new Map(
      (named.length === 0
        ? []
        : await this.db
            .select({ id: files.id, kind: files.kind, size: files.size })
            .from(files)
            .where(inArray(files.id, named))
      ).flatMap((row) => (isUnreadable(row.kind) ? [[row.id, row.size] as const] : [])),
    );
    // The content is read once for the reply: a smaller try of its request, after a file was deleted, sends the same.
    const fileChars = new Map<string, number>();
    if (!run.fileContents) {
      const contents = new Map<string, string>();
      const pictures = new Map<string, ImageRef>();
      const documentsOf = new Map<string, PdfRef>();
      const pagesOf = new Map<string, ImageRef[]>();
      for (const each of occurrences)
        if (kept.has(each.id) && each.fileId && each.included !== false) {
          const file = await this.files.row(run.userId, each.fileId, filesOf(run)).catch(() => null);
          // A picture is kept as a reference: its bytes are read as the request is sent.
          if (file?.kind === 'image') {
            pictures.set(each.id, {
              fileId: file.id,
              name: each.name,
              width: file.width ?? 0,
              height: file.height ?? 0,
              ...(each.callId === undefined && { label: photoLine(each.name, file.id) }),
            });
            continue;
          }
          if (!file) continue;
          const text = await this.files.textOf(file).catch(() => null);
          if (typeof text !== 'string') continue;
          fileChars.set(each.id, text.length);
          // A PDF as itself, as the message was fitted or the read gave it: its whole text when it cannot go so.
          const whole = each.form === 'pdf';
          const end = whole ? text.length : Math.min(each.end ?? text.length, text.length);
          contents.set(
            each.id,
            this.track(
              run,
              fileBlock(
                each.name,
                text.slice(whole ? 0 : each.start, end),
                end < text.length ? await this.files.goesOn(file, end, text.length) : undefined,
              ),
              {
                fileId: file.id,
                name: each.name,
                start: whole ? 0 : each.start,
                end,
                gone:
                  each.callId === undefined ? fileReference(each.name, true) : `${each.name} has since been deleted.`,
              },
            ),
          );
          if (file.kind !== 'pdf') continue;
          const pdf = await this.files.pdfText(file);
          if (whole)
            documentsOf.set(each.id, {
              fileId: file.id,
              name: each.name,
              pages: pdf.pages.length,
              cost: pdfCost(pdf.pages, cost),
              bytes: file.size,
              ...(each.callId === undefined && { label: pdfLine(each.name, file.id, pdf.pages.length) }),
            });
          // Pictures of the pages a read drew: those without text in its range, or all of them (`look`).
          if (each.form === 'pages' || each.form === 'look') {
            const first = pdf.pageAt(each.start);
            const last = pdf.pageAt(Math.max(each.start, end - 1));
            const drawn: ImageRef[] = [];
            for (let page = first; page <= last; page += 1)
              if (each.form === 'look' || !pdf.pages[page - 1]?.trim()) drawn.push(pagePicture(file, each.name, page));
            pagesOf.set(each.id, drawn);
            wantPages(run.fileBytes, drawn);
          }
        }
      run.fileContents = contents;
      run.fileImages = pictures;
      run.fileDocuments = documentsOf;
      run.filePages = pagesOf;
    }
    const contents = run.fileContents;
    const pictures = run.fileImages ?? new Map<string, ImageRef>();
    const pdfs = run.fileDocuments ?? new Map<string, PdfRef>();
    const pagePictures = run.filePages ?? new Map<string, ImageRef[]>();
    const sight = run.images ?? { sees: false, tools: false };
    const pdfSight = run.pdf ?? { message: false, tool: false };
    // A PDF goes as itself where the route takes it there (in a message, or in a tool's result).
    const asItself = (each: { id: string; callId?: string }) =>
      pdfs.has(each.id) && (each.callId === undefined ? pdfSight.message : pdfSight.tool);
    const documentCost = (pdf: PdfRef) => cost(pdf.label ?? pdfResult(pdf.name)) + pdf.cost;
    // A picture goes as itself on a model that sees it (one that a read gave, on a route that takes it in a result).
    const shows = (each: { id: string; callId?: string }) =>
      pictures.has(each.id) && sight.sees && (each.callId === undefined || sight.tools);
    const pictureCost = (picture: ImageRef) => cost(photoLine(picture.name, picture.fileId)) + imageTokens(picture);
    // What this reply answers always goes, its words included; the rest share half of what is left, newest first.
    const requiredCost =
      occurrences
        .filter((each) => each.seq > answered)
        .reduce((sum, each) => {
          const picture = pictures.get(each.id);
          const pdf = pdfs.get(each.id);
          if (pdf && asItself(each)) return sum + documentCost(pdf);
          return sum + (picture ? (shows(each) ? pictureCost(picture) : 0) : cost(contents.get(each.id) ?? ''));
        }, 0) +
      before
        .filter((row) => row.role === 'user' && row.seq > answered)
        .reduce((sum, row) => sum + cost(row.text) + PER_MESSAGE, 0);
    let older = Math.floor(Math.max(0, room - requiredCost) / 2);
    const pieces: { messageId: string; position: number; text: string; image?: ImageRef; document?: PdfRef }[] = [];
    // At most IMAGES_IN_VIEW pictures go, the newest; the others are named, as text that does not fit. At most
    // PDFS_IN_VIEW PDFs as themselves, and PDF_BYTES_IN_VIEW of them together; the others go as their text.
    let pictured = 0;
    let documentsIn = 0;
    let documentBytes = 0;
    const went: string[] = [];
    for (const each of [...occurrences].sort((a, b) => b.seq - a.seq || b.order - a.order)) {
      const pdf = pdfs.get(each.id);
      if (pdf && asItself(each) && documentsIn < PDFS_IN_VIEW && documentBytes + pdf.bytes <= PDF_BYTES_IN_VIEW) {
        let goes = true;
        if (each.seq <= answered) {
          const size = documentCost(pdf);
          if (size > older) goes = false;
          else older -= size;
        }
        if (goes) {
          documentsIn += 1;
          documentBytes += pdf.bytes;
          went.push(each.id);
          if (each.callId === undefined)
            pieces.push({
              messageId: each.messageId,
              position: each.position ?? 0,
              text: pdf.label ?? pdfLine(pdf.name, pdf.fileId, pdf.pages),
              document: pdf,
            });
          else {
            reads.set(each.messageId, { ...reads.get(each.messageId), [each.callId]: pdfResult(pdf.name) });
            readDocuments.set(each.messageId, { ...readDocuments.get(each.messageId), [each.callId]: pdf });
          }
          continue;
        }
      }
      const picture = pictures.get(each.id);
      if (picture) {
        let goes = shows(each) && pictured < IMAGES_IN_VIEW;
        if (goes && each.seq <= answered) {
          const size = pictureCost(picture);
          if (size > older) goes = false;
          else older -= size;
        }
        if (goes) {
          pictured += 1;
          went.push(each.id);
        }
        if (each.callId === undefined)
          pieces.push({
            messageId: each.messageId,
            position: each.position ?? 0,
            text: goes
              ? photoLine(picture.name, picture.fileId)
              : sight.sees
                ? fileReference(each.name, false, each.fileId, true)
                : photoLine(picture.name, picture.fileId, true),
            ...(goes && { image: picture }),
          });
        else if (goes) {
          reads.set(each.messageId, { ...reads.get(each.messageId), [each.callId]: photoResult(picture.name) });
          readImages.set(each.messageId, { ...readImages.get(each.messageId), [each.callId]: [picture] });
        }
        continue;
      }
      let block = contents.get(each.id) ?? null;
      if (block !== null && each.seq <= answered) {
        const size = cost(block);
        if (size > older) block = null;
        else older -= size;
      }
      const size = each.fileId === null ? undefined : unread.get(each.fileId);
      if (each.callId === undefined)
        pieces.push({
          messageId: each.messageId,
          position: each.position ?? 0,
          text:
            block ??
            (each.fileId && size !== undefined
              ? unreadReference(
                  each.name,
                  each.fileId,
                  size,
                  Boolean(run.choices?.computer),
                  taken.get(tookLine(each.name)),
                )
              : null) ??
            fileReference(
              each.name,
              each.fileId === null,
              each.fileId,
              each.included === false && each.fileId !== null,
            ),
        });
      else if (block !== null || each.fileId === null) {
        reads.set(each.messageId, {
          ...reads.get(each.messageId),
          [each.callId]: block ?? `Read ${each.name} (the file has since been deleted).`,
        });
        // Pictures of a PDF's pages that the read gave, beside its text: as many of the newest as the count of pictures
        // (and, for an older read, the room) takes, as the model call keeps them; the others named by their lines.
        const drawn = pagePictures.get(each.id) ?? [];
        if (block !== null && drawn.length > 0 && sight.sees && sight.tools) {
          const shown: ImageRef[] = [];
          for (const picture of [...drawn].reverse()) {
            if (pictured >= IMAGES_IN_VIEW) break;
            const size = imageTokens(picture);
            if (each.seq <= answered) {
              if (size > older) break;
              older -= size;
            }
            pictured += 1;
            shown.unshift(picture);
          }
          if (shown.length > 0) {
            went.push(each.id);
            readImages.set(each.messageId, { ...readImages.get(each.messageId), [each.callId]: shown });
          }
          const left = drawn.filter((picture) => !shown.includes(picture));
          if (left.length > 0)
            reads.set(each.messageId, {
              ...reads.get(each.messageId),
              [each.callId]: [block, ...left.map((picture) => pictureNotShown(picture.name))].join('\n'),
            });
        }
      }
    }
    run.pictured = went;
    // A read of a file deleted since: only the line that says so, also for a read that went before.
    const gone = await this.files.existing(
      replies.flatMap((row) => (row.tools as ToolCall[]).flatMap((call) => (call.file?.id ? [call.file.id] : []))),
    );
    for (const row of replies)
      for (const call of row.tools as ToolCall[])
        if (call.name === 'file_read' && call.status === 'done' && call.file?.id && !gone.has(call.file.id))
          reads.set(row.id, { ...reads.get(row.id), [call.id]: `${call.file.name} has since been deleted.` });
    // A message's files, in their order, before its words; its pictures in the same order.
    for (const piece of [...pieces].sort((a, b) => a.position - b.position)) {
      texts.set(
        piece.messageId,
        texts.has(piece.messageId) ? `${texts.get(piece.messageId)}\n${piece.text}` : piece.text,
      );
      if (piece.image) images.set(piece.messageId, [...(images.get(piece.messageId) ?? []), piece.image]);
      if (piece.document) documents.set(piece.messageId, [...(documents.get(piece.messageId) ?? []), piece.document]);
    }
    // A file this reply answers that goes only in part (or is only named), by its cut: the model must be able to read on. Decided with the
    // reply's first request, and saved with the request, so a recovered reply keeps it.
    run.filePartial ??= occurrences.some(
      (each) =>
        each.seq > answered &&
        each.callId === undefined &&
        kept.has(each.id) &&
        (each.included === false || (each.end !== null && each.end < (fileChars.get(each.id) ?? 0))),
    );
    const partial = run.filePartial;
    return { texts, reads, images, readImages, documents, readDocuments, inView: run.files.kept.length > 0, partial };
  }

  // Occurrences that leave the view for good: attachments (`message` or `message:position`) and reads (`read|…`).
  private async leave(ids: string[]): Promise<void> {
    for (const id of ids.filter((each) => !each.startsWith('read|'))) {
      const [messageId = '', position = '0'] = id.split(':');
      await this.db
        .update(messageFiles)
        .set({ leftViewAt: new Date() })
        .where(
          and(
            eq(messageFiles.messageId, messageId),
            eq(messageFiles.position, Number(position)),
            isNull(messageFiles.leftViewAt),
          ),
        );
    }
    for (const id of ids.filter((each) => each.startsWith('read|'))) {
      const [, messageId = '', workflowId = '', callId = ''] = id.split('|');
      await this.db
        .update(fileReads)
        .set({ leftViewAt: new Date() })
        .where(
          and(
            eq(fileReads.messageId, messageId),
            eq(fileReads.workflowId, workflowId),
            eq(fileReads.callId, callId),
            isNull(fileReads.leftViewAt),
          ),
        );
    }
  }

  // A request refused for its size while it carried pictures: they leave the view for good (those of the messages and
  // earlier reads, and those this reply read), so the next message does not send them again; they stay in Files.
  private async picturesLeave(run: Run): Promise<void> {
    await this.leave(run.pictured ?? []);
    await this.db
      .update(fileReads)
      .set({ leftViewAt: new Date() })
      .where(
        and(
          eq(fileReads.messageId, run.id),
          eq(fileReads.workflowId, run.workflowId),
          isNull(fileReads.leftViewAt),
          or(
            isNotNull(fileReads.form),
            inArray(fileReads.fileId, this.db.select({ id: files.id }).from(files).where(eq(files.kind, 'image'))),
          ),
        ),
      );
  }

  // A picture, a PDF's original or a page of it drawn, as a request sends it.
  private async loadFile(run: Run, file: ImageRef | PdfRef) {
    // A picture of the assistant's screen or of a file on its computer, kept with its reply.
    const kept = keptPicture(file.fileId);
    if (!kept) return loadFile(this.files, run.userId, filesOf(run), run.fileBytes, file);
    const [row] = await this.db
      .select({ data: screenPictures.data })
      .from(screenPictures)
      .where(eq(screenPictures.id, kept));
    return row
      ? { data: new Uint8Array(row.data), mediaType: pictureType(row.data) }
      : { text: `[A picture of ${file.name}, no longer kept.]`, gone: true };
  }

  // Saved steps as they are sent again: a part of a file that a step read is read again from where it was, or said to
  // be deleted; a picture, a PDF as itself and pictures of a PDF's pages go so again, by reference, where the model and
  // its route take them (`cost` counts a PDF's text).
  private async readSteps(
    run: Run,
    steps: SavedStep[],
    cost: (text: string) => number,
    undone: Set<string>,
    cards: Map<string, AboutYouDecision | 'waiting'>,
    suggested: PluginSuggestionStates,
    skillCards: SkillSuggestionStates,
  ): Promise<SavedStep[]> {
    const out: SavedStep[] = [];
    const sight = run.images ?? { sees: false, tools: false };
    for (const step of steps) {
      const calls: SavedStep['calls'] = [];
      for (const call of step.calls) {
        const receipt = (call.output as ToolOutcome | null)?.reminder?.receiptId;
        if (receipt && undone.has(receipt)) {
          calls.push({ ...call, output: { result: 'Reminder change undone.' } });
          continue;
        }
        // A card for About you that the person answered meanwhile reads as answered.
        const card = (call.output as ToolOutcome | null)?.aboutYou?.id;
        const decided = card && cards.get(card);
        if (decided && decided !== 'waiting') {
          calls.push({ ...call, output: { output: ABOUT_YOU_LATER[decided], status: 'done', summary: '' } });
          continue;
        }
        const plugin = (call.output as ToolOutcome | null)?.pluginSuggestion;
        const answered = plugin && suggested[plugin.id];
        if (answered && answered !== 'waiting') {
          calls.push({
            ...call,
            output: { output: suggestedLater(plugin.name, answered), status: 'done', summary: '' },
          });
          continue;
        }
        const written = (call.output as ToolOutcome | null)?.skillSuggestion;
        const state = written && skillCards[written.id];
        if (state && state.status !== 'waiting') {
          calls.push({ ...call, output: { output: skillLater(written, state), status: 'done', summary: '' } });
          continue;
        }
        const kept = (
          call.output as {
            fileRead?: {
              fileId: string;
              name: string;
              start: number;
              end: number;
              image?: boolean;
              form?: 'pdf';
              pictures?: number[];
            };
          } | null
        )?.fileRead;
        if (!kept) {
          calls.push(call);
          continue;
        }
        const file = await this.files.row(run.userId, kept.fileId, filesOf(run)).catch(() => null);
        if (!file) {
          calls.push({ ...call, output: { error: `${kept.name} has since been deleted.` } });
          continue;
        }
        if (kept.image) {
          if (!sight.sees || !sight.tools)
            calls.push({ ...call, output: { error: sight.sees ? noToolImages(kept.name) : cannotSee(kept.name) } });
          else
            calls.push({
              ...call,
              output: { id: kept.fileId, name: kept.name, image: true },
              images: [{ fileId: file.id, name: kept.name, width: file.width ?? 0, height: file.height ?? 0 }],
            });
          continue;
        }
        if (kept.form === 'pdf') {
          const pdf = await this.files.pdfText(file).catch(() => null);
          if (pdf && run.pdf?.tool)
            calls.push({
              ...call,
              output: { id: kept.fileId, name: kept.name, pdf: true, pages: pdf.pages.length },
              documents: [
                {
                  fileId: file.id,
                  name: kept.name,
                  pages: pdf.pages.length,
                  cost: pdfCost(pdf.pages, cost),
                  bytes: file.size,
                },
              ],
            });
          else
            calls.push({
              ...call,
              output: { id: kept.fileId, name: kept.name, note: `Read ${kept.name} again by pages when needed.` },
            });
          continue;
        }
        const text = await this.files.textOf(file).catch(() => null);
        if (typeof text !== 'string') {
          calls.push({ ...call, output: { error: `${kept.name} has since been deleted.` } });
          continue;
        }
        const end = Math.min(kept.end, text.length);
        const block = this.track(
          run,
          fileBlock(
            kept.name,
            text.slice(kept.start, end),
            end < text.length ? await this.files.goesOn(file, end, text.length) : undefined,
          ),
          { fileId: file.id, name: kept.name, start: kept.start, end, gone: `${kept.name} has since been deleted.` },
        );
        const drawn = sight.sees && sight.tools ? (kept.pictures ?? []) : [];
        calls.push({
          ...call,
          output: { id: kept.fileId, name: kept.name, start: kept.start, end, text: block },
          ...(drawn.length > 0 && {
            images: (() => {
              const pictures = drawn.map((page) => pagePicture(file, kept.name, page));
              wantPages(run.fileBytes, pictures);
              return pictures;
            })(),
          }),
        });
      }
      out.push({ ...step, calls });
    }
    return out;
  }

  // The messages before the reply and after the summary's boundary, oldest first, read back in pages until they hold
  // more than the room.
  private async readBack(run: Run, after: number, room: number, cost: (text: string) => number, blocks: boolean) {
    const rows: MessageRow[] = [];
    let below = run.seq;
    let used = 0;
    while (used <= room) {
      const page = await this.db
        .select()
        .from(messages)
        .where(and(eq(messages.chatId, run.chatId), lt(messages.seq, below), gt(messages.seq, after)))
        .orderBy(desc(messages.seq))
        .limit(HISTORY_PAGE);
      rows.push(...page);
      used += page.reduce(
        (sum, row) => sum + cost(row.text) + (blocks && row.memory?.block ? cost(`\n\n${row.memory.block}`) : 0),
        0,
      );
      const oldest = page.at(-1);
      if (!oldest || page.length < HISTORY_PAGE) break;
      below = oldest.seq;
    }
    return rows.reverse().map((row) => ({
      ...row,
      tools: row.tools as ToolCall[],
      sources: row.sources as ChatMessage['sources'],
    }));
  }

  // Keeps the text so far in the row, so that a crash loses only the newest of it. A row that is gone, as when the
  // assistant was deleted, ends the run.
  private async checkpoint(run: Run): Promise<void> {
    const rows = await this.db
      .update(messages)
      .set({ text: run.text, tools: run.tools })
      .where(this.mine(run))
      .returning({ id: messages.id });
    if (rows.length === 0 && !run.ended) {
      run.ended = Promise.resolve(null);
      run.controller.abort();
      this.forget(run);
    }
  }

  // Waits for the answer to a card; null when none came by its deadline.
  private answerOf(opened: { id: string; expiresAt: number }) {
    return waitApproval(opened.id, opened.expiresAt).catch((error) => {
      // The server stops: the reply goes on from here after the start. As a failed tool call it would go on now, with
      // steps that its recovery does not match.
      if (this.closing) return new Promise<never>(() => {});
      throw error;
    });
  }

  // Ends a reply, once: the first caller decides how. It stops the model, waits for a tool that is running, writes the
  // row and tells the pages. Null
  // when the row was gone, or could not be written; `settleOrphan` then ends it later.
  private finish(
    run: Run,
    status: 'complete' | 'stopped' | 'failed',
    error: Said | string | null = null,
  ): Promise<ChatMessage | null> {
    // While the server closes, nothing ends: the workflow stays pending and the next start continues it.
    if (this.closing) return new Promise<never>(() => {});
    run.ended ??= (async () => {
      run.controller.abort();
      try {
        // A tool that is writing ends first, so that what it did is in the reply.
        await Promise.allSettled([...run.running]);
        // A tool can run before the reply has read its call from the stream: its call is added here.
        const unseen = [...run.outcomes]
          .filter(([id]) => !run.tools.some((call) => call.id === id))
          .map(([id, { name }]): ToolCall => ({ id, name, offset: run.text.length, status: 'running', summary: '' }));
        const tools = withEnded(
          [...run.tools, ...unseen].map((call) => {
            const outcome =
              call.status === 'running' || call.status === 'waiting' ? run.outcomes.get(call.id) : undefined;
            return outcome ? withOutcome(call, outcome) : call;
          }),
        );
        const end = {
          status,
          text: run.text,
          ...reason(error),
          tools,
          sources: run.sources,
          // Stopped at its effort limit: Keep going takes it on from its text and steps.
          continuable: status === 'complete' && run.paused !== null && run.handoff === null,
          continuation:
            status === 'complete' && run.handoff
              ? // Handed its task on: what it did stays, for the reply that goes on (it is not Keep going's).
                {
                  text: run.text,
                  steps: keptSteps(run.handoff),
                  tools: [],
                  sources: [],
                  pausedAt: new Date().toISOString(),
                }
              : status === 'complete' && run.paused
                ? {
                    text: run.text,
                    steps: keptSteps(run.paused),
                    tools,
                    sources: run.sources,
                    model: run.model.ref,
                    pausedAt: new Date().toISOString(),
                  }
                : null,
        };
        // From the workflow, the end is a saved step: a recovered workflow does not end the reply, or start the next
        // one, twice. From Stop, it runs here.
        const ended =
          status !== 'stopped' && inWorkflow()
            ? await savedOnce('end', () => this.endReply(run, end))
            : await this.endReply(run, end);
        if (!ended.ended) return null;
        // Files that came with the messages it answered are described now that it has ended, however it ended.
        void this.describer.kick(filesOf(run));
        const rows = await this.db
          .select()
          .from(messages)
          .where(inArray(messages.id, [run.id, ...(ended.next ? [ended.next] : []), ...ended.people]));
        const byId = new Map(rows.map((each) => [each.id, each]));
        const row = byId.get(run.id);
        if (!row) return null;
        const tell = (each: MessageRow | undefined) =>
          each && this.say(run.userId, { ...run, id: run.chatId }, view(each));
        // The next reply first, so that a page never sees the chat done between the two.
        tell(ended.next ? byId.get(ended.next) : undefined);
        const message = await this.suggestions.markMessage(run.userId, view(row));
        tell(row);
        for (const id of ended.people) tell(byId.get(id));
        // A reply that handed its task on is not learned from, nor summarized: the reply that goes on is.
        if (run.handoff) return message;
        // With Advanced memory, a finished reply is learned from, after it is saved; then the chat may be summarized.
        const learning =
          // Learned from once: Keep going is the same exchange.
          status === 'complete' && run.learn && !run.from
            ? this.facts.afterReply(run.learn, (changed) => void this.tell(changed).catch(() => {}))
            : undefined;
        if (run.summary && (status === 'complete' || run.tooLong)) this.summaries.afterReply(run.summary, learning);
        return message;
      } catch (failure) {
        this.logger.error(`The end of a reply could not be saved: ${noteError('chat', failure)}`);
        return null;
      } finally {
        this.forget(run);
      }
    })();
    return run.ended;
  }
}
