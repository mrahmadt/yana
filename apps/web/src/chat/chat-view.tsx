import {
  type AssistantView,
  askedIn,
  type ChatMessage,
  EVERYONE,
  type FirstIdea,
  GROUP_REPLIES_MAX,
  isCommandDraft,
  isPageFailure,
  isToolFailure,
  isUnread,
  isUnreadable,
  MESSAGE_FILES_MAX,
  MESSAGE_IMAGES_MAX,
  type MessageFile,
  type MessageQuote,
  needsYouOf,
  QUOTE_MAX,
  type ReadMark,
  type ReplyCost,
  type SavedReplyMark,
  SNOOZE_CHOICES,
  type SnoozeChoice,
  secretIn,
  speakable,
  type ToolCall,
  teamLabels,
  type VoiceChoice,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import {
  ArrowDown,
  Ban,
  Bell,
  BellRing,
  Bookmark,
  BookmarkCheck,
  BookOpen,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Clock,
  CloudOff,
  Copy,
  Eye,
  FilePen,
  FileText,
  Film,
  FolderOpen,
  FolderSearch,
  Globe,
  Hand,
  History,
  ImageIcon,
  KeyRound,
  Lightbulb,
  ListChecks,
  ListPlus,
  Loader2,
  MapPin,
  MessagesSquare,
  Mic,
  Monitor,
  MousePointerClick,
  NotebookPen,
  PanelsTopLeft,
  Paperclip,
  Play,
  Plug,
  Reply as ReplyIcon,
  RotateCcw,
  RotateCw,
  ScrollText,
  Search,
  SendHorizontal,
  Server,
  Square,
  SquareTerminal,
  TextSelect,
  Volume2,
  X,
} from 'lucide-react';
import {
  createContext,
  type FormEvent,
  type KeyboardEvent,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useOutletContext, useParams } from 'react-router';
import { ApiError, api, errorText, warmUp } from '../api';
import { sawReply } from '../app/activity';
import { assistantTab } from '../app/data';
import { forgetIdeas, type IdeaState } from '../app/ideas';
import { RunUsage } from '../app/routine-runs';
import { removeSavedReply, type SavedScope, saveReply } from '../app/saved-replies';
import type { ShellContext } from '../app/shell';
import { bottomBar } from '../components/bottom-bar';
import { AssistantMark, WorkingKite } from '../components/kite';
import { Loading } from '../components/loading';
import { MenuButton, TextToggle } from '../components/overlay';
import { PageState } from '../components/page-state';
import { Button, Notice } from '../components/ui';
import { ComputerNeeded } from '../files/computer-needed';
import { DropHint, useFileDrop } from '../files/drop';
import {
  AttachChip,
  type AttachState,
  FileCard,
  FilePreview,
  type FileRef,
  IMAGE_TYPES,
  MadePicture,
  MadeVideo,
  MessageFiles,
  needsComputer,
  OpenFile,
  openView,
  refOf,
  uploadFile,
} from '../files/files';
import { CannotSee, FileNotices, showsCannotSee } from '../files/notices';
import { formatDate, formatElapsed, isolate } from '../i18n/format';
import { lineText, saidText } from '../i18n/said';
import { askAi } from '../phone/ai-ask';
import { OWN_USE, selectText, useHold } from '../phone/hold';
import { type LaterFile, useHoldPhotos } from '../phone/hold-photos';
import { DICTATE } from '../phone/icon-actions';
import { takeShared } from '../phone/shared';
import { MenuBox } from '../phone/sheet';
import { haptic } from '../phone/touch';
import { AccountNotice } from '../plugins/account-notice';
import { OwnPluginIcon } from '../plugins/own-icon';
import { PutInBox } from '../plugins/put-in-box';
import { AboutYouCard } from './about-you-card';
import { ApprovalCard, Approvals } from './approval-card';
import { CardAskCard } from './card-ask-card';
import { copyRich, copyText } from './clipboard';
import { CodeAskCard } from './code-ask-card';
import { useCommandMenu } from './command-menu';
import { useCommandResults } from './command-results';
import { ComputerOffer } from './computer-offer';
import { canReadAloud } from './device-voice';
import { dirOf } from './direction';
import {
  addIdea,
  addPicked,
  addReady,
  afterRefusal,
  changeAttached,
  type Draft,
  draftOf,
  holdDropped,
  ideasAt,
  imagesFull,
  isUploading,
  keepDraft,
  readyFiles,
  takeOff,
  uploadEnded,
  uploadQueue,
  watchAttached,
} from './drafts';
import { listenToChats } from './events';
import { FirstPlugins } from './first-plugins';
import { inUse, onUse } from './in-use';
import { KeyAskCard } from './key-ask-card';
import { LoginAskCard } from './login-ask-card';
import { Markdown, PictureAddresses } from './markdown';
import { WithMentions } from './mention-chip';
import { useMentionMenu } from './mention-menu';
import { type Mentionable, Mentionables, mentionable, useSameTeam } from './mentions';
import { MessageBox, type MessageBoxHandle, returnMakesLine, SEND_KEYS } from './message-box';
import { type ComputerTab, NeedsYouCard, OpenScreen, type ScreenFor } from './needs-you-card';
import { readPaste } from './paste';
import { PayAskCard } from './pay-ask-card';
import { PlaceAskCard } from './place-ask-card';
import { PluginCard } from './plugin-card';
import { QuestionCard } from './question-card';
import { replyHtml } from './reply-html';
import { replyPieces } from './reply-pieces';
import { reminderTime, replyTime } from './reply-time';
import { RoutineCard } from './routine-card';
import { SaveSecretDialog, SecretCaught } from './secret-catch';
import { SkillCard, SkillRemovalCard } from './skill-card';
import { backgroundOf, foldSteps, hasFailed, liveSteps, wasRefused } from './steps';
import { settleTail } from './stream-tail';
import type { useChat } from './use-chat';
import { type ReadAloud, useReadAloud } from './use-read-aloud';
import { useVoiceTyping, VoiceBar } from './voice-typing';

// Its own part of the app: only a chat with a view loads it.
const ToolView = lazy(() => import('../plugins/tool-view'));

// How near the end of the chat still counts as reading its end, in pixels.
const NEAR_END = 80;

// A group's chat on this screen. Its members, in the group's order, answer under their own names; one that was
// deleted is not among them. Its files are its own. What belongs to one assistant's chat is left out until a group
// has it: commands. `read`: the newest reply that the person has seen in it; `former`: the space's
// other assistants, which may have been its members and keep their names on what they wrote.
export type GroupChat = {
  id: string;
  name: string;
  spaceId: string;
  members: AssistantView[];
  former?: AssistantView[];
  read: ReadMark;
  // Opens the screen of a member's computer, for its cards.
  openScreen: (assistantId: string, needsYou?: ScreenFor, view?: ComputerTab) => void;
};

// No one to name.
const NO_ONE: Mentionable[] = [];

// In a group, a reply's cards open the screen of the member that wrote it, while its computer is on.
function MemberScreen({ group, children }: { group?: GroupChat; children: ReactNode }) {
  const own = useContext(OpenScreen);
  const id = useContext(ChatAssistant);
  const open = group?.openScreen;
  const on = group?.members.some((member) => member.id === id && member.computerOn);
  const value = useMemo(
    () => (open && id && on ? (needsYou?: ScreenFor, view?: ComputerTab) => open(id, needsYou, view) : null),
    [open, id, on],
  );
  return <OpenScreen.Provider value={group ? value : own}>{children}</OpenScreen.Provider>;
}

// How a reply began, as the message that answers it quotes it: one line.
function quoteOf(reply: ChatMessage): MessageQuote {
  const line = reply.text.replace(/\s+/g, ' ').trim();
  return {
    messageId: reply.id,
    assistantId: reply.assistantId ?? null,
    text: line.length > QUOTE_MAX ? `${line.slice(0, QUOTE_MAX - 1)}…` : line,
  };
}

// What a message answers, above its bubble or in the box: whose reply (`label`) and how it began.
function Quote({ label, text }: { label: string; text: string }) {
  return (
    <p className="message-quote">
      <span className="message-quote-name">{label}</span>
      <span dir={dirOf(text)}>{text}</span>
    </p>
  );
}

// The chat with an assistant (`assistant`) or of a group (`group`): its messages, and the box that the person writes
// in. `team`: in the main assistant's chat, the space's other assistants that "@" names.
export function ChatView({
  assistant,
  group,
  marks,
  chat,
  team,
  place,
}: {
  assistant?: AssistantView;
  group?: GroupChat;
  marks: SavedReplyMark[] | undefined;
  chat: ReturnType<typeof useChat>;
  team?: Mentionable[];
  // Where the chat was left, kept while another tab is open; null is its end.
  place?: { current: number | null };
}) {
  const { t, i18n } = useTranslation();
  // Whose chat it is, for what is kept and named by it.
  const owner = assistant ?? group;
  const ownerId = owner?.id ?? '';
  const ownerName = owner?.name ?? '';
  const spaceId = owner?.spaceId ?? '';
  // A group's members as "@" names them and as their replies are headed: a name that two share gets its place.
  const members = useMemo(() => {
    if (!group) return undefined;
    const labels = teamLabels(group.members.map((member) => member.name));
    return group.members.map((member, at) => mentionable(member, labels[at] ?? member.name));
  }, [group]);
  // What "@" offers in a group: its members, then everyone.
  const askable = useMemo(
    () =>
      members && [
        ...members,
        {
          id: EVERYONE,
          label: EVERYONE,
          about: t('groups.everyone'),
          pictures: members.slice(0, 3).flatMap((member) => member.pictures),
        },
      ],
    [members, t],
  );
  // Whom "@" names in this chat: shown as chips in its messages and in the box.
  const named = useSameTeam(askable ?? team ?? NO_ONE);
  const labelOf = (id: string | null | undefined) => members?.find((member) => member.id === id)?.label;
  // Under a message that named no one: the members that Yana chose to answer it, those still in the group.
  const chosenNote = (chosen: string[]) => {
    const names = chosen.flatMap((id) => labelOf(id) ?? []);
    return names.length > 0 ? (
      <p className="message-note">
        {t('groups.chose', {
          names: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(names.map(isolate)),
        })}
      </p>
    ) : null;
  };
  // In a group, a failed reply can be tried again while it answers the person's newest message, no one is writing, and
  // its writer, still a member, has no newer reply: the new answer comes at the end.
  const retryable = (reply: ChatMessage) => !writing && latest(reply);
  // Whether a group's reply answers the person's newest message, and its writer, a member, has no newer reply.
  const latest = (reply: ChatMessage) =>
    labelOf(reply.assistantId) !== undefined &&
    !chat.messages.some(
      (message) =>
        message.seq > reply.seq &&
        (message.role === 'user' || (!message.routine && message.assistantId === reply.assistantId)),
    );
  const writerName = (id: string | null | undefined) =>
    labelOf(id) ?? group?.former?.find((assistant) => assistant.id === id)?.name ?? t('groups.formerMember');
  // The assistant that wrote a reply. In a group, none once it was deleted.
  const writerOf = (reply: ChatMessage) =>
    assistant ?? [...(group?.members ?? []), ...(group?.former ?? [])].find((each) => each.id === reply.assistantId);
  // A sentence about a reply's writer, or the one for a writer that is no longer in the group.
  const replyToLabel = (id: string | null | undefined) => {
    const name = labelOf(id);
    return name ? t('groups.replyTo', { name }) : t('groups.replyToFormer');
  };
  const replyingToLabel = (id: string | null | undefined) => {
    const name = labelOf(id);
    return name ? t('groups.replyingTo', { name }) : t('groups.replyingToFormer');
  };
  // In a group's chat: the reply that the next message answers.
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const saved = useMemo(() => marks && new Map(marks.map((mark) => [mark.messageId, mark.id])), [marks]);
  const [draft, setDraft] = useState(() => draftOf(ownerId).text);
  const [behind, setBehind] = useState(false);
  // A message on its way to the server, shown at once: through a remote address the answer takes a moment. `after`
  // is the newest message when it was sent; a newer one means that the chat has it.
  const [sending, setSending] = useState<{
    text: string;
    files: FileRef[];
    after: number;
    quote?: MessageQuote;
  } | null>(null);
  // The files that go with the next message, in order: uploading, ready or refused. They are kept outside this page, so
  // that an upload goes on while the person is on another one.
  const attached = useSyncExternalStore(
    useCallback((told) => watchAttached(ownerId, told), [ownerId]),
    () => draftOf(ownerId).attached,
  );
  const setAttached = (change: (list: Draft['attached']) => Draft['attached']) => changeAttached(ownerId, change);
  // A refusal was read once the person leaves; one that comes while they are away is there when they come back.
  useEffect(
    () => () =>
      changeAttached(ownerId, (list) =>
        list.some((item) => item.error !== null) ? list.filter((item) => item.error === null) : list,
      ),
    [ownerId],
  );
  // The box as it is now, for an answer that comes later; kept for the assistant while the person is on another page.
  // The ideas of the Ideas page whose message is in the box: they go with the message, and leave with its words.
  const [ideas, setIdeas] = useState<string[]>(() => draftOf(ownerId).ideas ?? []);
  const now = useRef<Draft>({ text: draft, attached, ideas });
  now.current = { text: draft, attached, ideas };
  useEffect(
    () => keepDraft(ownerId, { text: draft, attached: draftOf(ownerId).attached, ideas }),
    [ownerId, draft, ideas],
  );
  // The words at which the box's ideas changed, for Undo and Redo, and the words before the last change.
  const ideasKnown = useRef(new Map<string, string[]>());
  const draftWas = useRef(draft);
  const draftBack = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the ideas follow the words.
  useEffect(() => {
    const next = ideasAt(ideasKnown.current, ideas, draftWas.current, draft, draftBack.current);
    draftWas.current = draft;
    draftBack.current = false;
    if (next !== ideas) setIdeas(next);
  }, [draft]);
  // Whether the person left this chat: an answer that comes later finds no box to write in.
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  // Why some of the files picked could not be attached.
  const [attachProblem, setAttachProblem] = useState<string | null>(null);
  // The computer was turned on for a file that was refused: the box says to add it again.
  const [computerOn, setComputerOn] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  // The box's uploads: three at a time, however many times files are picked.
  const queue = useRef(uploadQueue(3));
  const [previewing, showPreview] = useState<FileRef | null>(null);
  // A PDF opens in the browser's own viewer, in a new tab; other files in the preview.
  const setPreviewing = useCallback(
    (file: FileRef | null) => (file?.kind === 'pdf' ? openView(file.id) : showPreview(file)),
    [],
  );
  const scroller = useRef<HTMLElement>(null);
  // The person's place in the chat: its end, or where they were before another tab was open.
  const atEnd = useRef((place?.current ?? null) === null);
  // Where the chat was scrolled to last, to tell the person moving up from the chat growing.
  const lastTop = useRef(0);
  const { me } = useOutletContext<ShellContext>();
  const readAloud = useReadAloud(chat.chatId, me.readAloud);
  useEffect(() => {
    if (readAloud.reading && !chat.messages.some((message) => message.id === readAloud.reading?.id)) readAloud.stop();
  }, [chat.messages, readAloud.reading, readAloud.stop]);
  const voice = useVoiceTyping(me.dictation, (text) =>
    setDraft((old) => (old.trim() ? `${old.trimEnd()} ${text}` : text)),
  );
  const speak = () => {
    readAloud.stop();
    voice?.start();
  };
  // What a screen reader is told after an action under a reply, such as Copied.
  const [announce, setAnnounce] = useState('');
  useEffect(() => {
    if (!announce) return;
    const timer = setTimeout(() => setAnnounce(''), 2000);
    return () => clearTimeout(timer);
  }, [announce]);
  const box = useRef<MessageBoxHandle>(null);
  // A screen reader is told when a message sent during a reply waits for it or joins its task; not for the messages
  // that were there when the chat opened.
  const deliveries = useRef<{ seen: Map<string, ChatMessage['delivery']>; newest: number } | null>(null);
  useEffect(() => {
    if (chat.phase !== 'ready') return;
    const people = chat.messages.filter((message) => message.role === 'user');
    const before = deliveries.current;
    deliveries.current = {
      seen: new Map(people.map((message) => [message.id, message.delivery])),
      newest: Math.max(before?.newest ?? 0, ...people.map((message) => message.seq)),
    };
    if (!before) return;
    for (const message of people) {
      const was = before.seen.get(message.id);
      // A message just sent that waits, or one that waited and joined; earlier messages loaded later are not news.
      if (message.delivery === 'waiting' && was === undefined && message.seq > before.newest)
        setAnnounce(t('chat.announceWaiting'));
      else if (message.delivery === 'joined' && was === 'waiting' && !group) setAnnounce(t('chat.announceJoined'));
    }
  }, [chat.phase, chat.messages, t, group]);
  // Which button's request is on its way, so that only it shows so.
  const [acting, setActing] = useState<'send' | 'stop' | null>(null);

  const newest = chat.messages.findLast((message) => !message.routine);
  // The cards whose plugin was enabled and after which the assistant went on by itself.
  const wentOn = new Set(chat.messages.flatMap(({ routine }) => (routine?.kind === 'enabled' ? [routine.cardId] : [])));
  // A look back came by itself: its cards wait until the next message of the chat.
  const unasked = (message: ChatMessage) =>
    message.routine?.kind === 'review' && (!newest || chat.messages.indexOf(newest) < chat.messages.indexOf(message));
  // The reply being written, which may be above the person's newest messages: those wait for it.
  const writing = chat.messages.findLast((message) => message.role === 'assistant' && message.status === 'streaming');
  // The pictures found on the pages that the chat's loaded replies read: the only pictures a reply may show. The same
  // set while they stay the same, so that the replies are not drawn again.
  const pictureList = chat.messages
    .flatMap((message) => message.tools.flatMap((call) => pagePicturesOf(call).map((picture) => picture.url)))
    .join('\n');
  const pictures = useMemo(() => new Set(pictureList ? pictureList.split('\n') : []), [pictureList]);
  // What an approval card needs from the chat: whose request it is, and reading the chat again after an answer.
  const approvals = useMemo(
    () => ({
      name: ownerName,
      reload: chat.reload,
      merge: chat.take,
    }),
    [ownerName, chat.reload, chat.take],
  );
  const onItsWay = sending && (newest?.seq ?? 0) <= sending.after ? sending : null;
  // In a group, the last reply that the person's newest message gets: a line under it says so.
  const lastReply = (() => {
    if (!group || onItsWay) return null;
    const replies = chat.messages
      .slice(chat.messages.findLastIndex((message) => message.role === 'user') + 1)
      .filter((message) => !message.routine);
    // Not once a reply was tried again after it.
    const last = replies.length === GROUP_REPLIES_MAX ? replies.at(-1) : undefined;
    return last && last.status !== 'streaming' ? last.id : null;
  })();
  // A message on its way to a group that names no one and answers no reply: Yana is choosing who answers it.
  const choosing =
    onItsWay &&
    members &&
    members.length > 1 &&
    !onItsWay.quote &&
    askedIn(
      onItsWay.text,
      members.map((member) => member.label),
    ).length === 0;
  const ready = readyFiles(attached);
  // A message can be sent while a reply is being written: it joins the reply's task, or waits for it. Files alone are
  // a message too; files still uploading are waited for, and refused ones are left out.
  // In a group's chat, for now: none is a command.
  const noCommands = Boolean(group) && isCommandDraft(draft);
  const canSend =
    chat.phase === 'ready' &&
    !chat.busy &&
    !isUploading(attached) &&
    (draft.trim() !== '' || ready.length > 0) &&
    !noCommands;

  const queryClient = useQueryClient();

  // Files picked in the box are uploaded at once, three at a time, and wait on the server for the message, which puts
  // them in the assistant's Files (in a group's chat, in the group's). Each chip shows how its own upload went.
  async function attach(picked: (File | LaterFile)[]) {
    const to = assistant?.id ?? (group && { groupId: group.id });
    if (!to || picked.length === 0) return;
    const {
      attached: next,
      added,
      from,
      left: over,
      imagesLeft,
    } = addPicked(
      draftOf(ownerId).attached,
      picked.map((file) => ({ name: file.name, image: IMAGE_TYPES.includes(file.type) })),
    );
    setAttached(() => next);
    setComputerOn(false);
    setAttachProblem(
      over > 0
        ? t('files.tooMany', { max: MESSAGE_FILES_MAX })
        : imagesLeft > 0
          ? t('files.tooManyImages', { max: MESSAGE_IMAGES_MAX })
          : null,
    );
    const tasks = added.map((chip, index) => async () => {
      const one = picked[from[index] ?? -1];
      if (!one) return;
      const file = one instanceof File ? one : await one.read().catch(() => null);
      if (!file) {
        uploadEnded(ownerId, chip.key, { error: t('chat.photos.failed'), computerOff: false });
        return;
      }
      try {
        uploadEnded(ownerId, chip.key, await uploadFile(to, file, 'chat'));
      } catch (cause) {
        uploadEnded(ownerId, chip.key, { error: errorText(cause), computerOff: needsComputer(cause) });
      }
    });
    const release = holdDropped(ownerId);
    await queue.current.add(tasks);
    release();
  }
  const paperclip = useRef<HTMLButtonElement>(null);
  const [photosDenied, setPhotosDenied] = useState(false);
  const recentPhotos = useHoldPhotos(
    paperclip,
    (photo) => void attach([photo]),
    () => setPhotosDenied(true),
  );
  const putOnMessage = (file: FileRef) => {
    setAttachProblem(
      imagesFull(now.current.attached, file) ? t('files.tooManyImages', { max: MESSAGE_IMAGES_MAX }) : null,
    );
    setAttached((list) => addReady(list, file));
    box.current?.focus();
  };

  // Use in chat, from the assistant's Files: the file waits in the box. The address keeps no state, so that going back
  // or reloading does not attach it again.
  const location = useLocation();
  const navigate = useNavigate();
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the page is opened with a file.
  useEffect(() => {
    const waiting = (location.state as Partial<AttachState> | null)?.attach;
    if (!waiting || waiting.assistantId !== owner?.id) return;
    putOnMessage({ id: waiting.id, name: waiting.name, kind: waiting.kind });
    navigate(location.pathname, { replace: true, state: null });
  }, [location.state]);

  // From the Ideas page: the idea's message waits in the box, under the words that are there, for the person to read
  // and send. The address keeps no state, as for a file.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the page is opened with an idea.
  useEffect(() => {
    const idea = (location.state as Partial<IdeaState> | null)?.idea;
    if (!idea || idea.assistantId !== assistant?.id) return;
    const next = addIdea(now.current, idea);
    ideasKnown.current.set(now.current.text, now.current.ideas ?? []);
    ideasKnown.current.set(next.text, next.ideas ?? []);
    setDraft(next.text);
    setIdeas(next.ideas ?? []);
    navigate(location.pathname, { replace: true, state: null });
    const element = box.current;
    element?.focus();
    // Once the box shows the message, the person goes on where it ends.
    requestAnimationFrame(() => element?.setSelectionRange(next.text.length, next.text.length));
  }, [location.state]);

  // From another app, through the phone's share sheet: it waits in the box as well.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the chat opens.
  useEffect(() => {
    const shared = takeShared(owner?.id);
    if (!shared) return;
    if (shared.text) setDraft((old) => (old.trim() ? `${old.trimEnd()}\n${shared.text}` : shared.text));
    void attach(shared.files);
  }, [owner?.id]);

  // From the app's icon: the chat listens at once. The address does not keep it, so that going back is quiet.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the page is opened to speak.
  useEffect(() => {
    if (location.search !== DICTATE || chat.phase !== 'ready') return;
    navigate(location.pathname, { replace: true });
    speak();
  }, [location.search, chat.phase]);

  // The newest reply, once it has ended, has been seen while this chat is on a screen that someone uses: the sidebar and
  // the person's other pages stop showing it as new. A read that did not reach the server is sent again when someone
  // comes back to the page or the stream starts again.
  const reply = chat.messages.findLast((message) => message.role === 'assistant' && !message.routine);
  const routine = chat.messages.findLast((message) => message.routine);
  const sentRead = useRef({ reply: '', routine: '' });
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the newest reply or what was seen changes.
  useEffect(() => {
    const seen = assistant?.read ?? group?.read;
    if (!chat.chatId || !seen) return;
    const mark = (message: ChatMessage, kind: 'reply' | 'routine') => {
      const key = `${message.id}:${message.attempt}`;
      if (sentRead.current[kind] === key) return;
      sentRead.current[kind] = key;
      api<ReadMark>('POST', `/api/chats/${chat.chatId}/read`, { messageId: message.id, attempt: message.attempt })
        .then((read) =>
          assistant
            ? sawReply(queryClient, assistant.id, read)
            : queryClient.invalidateQueries({ queryKey: ['groups'] }),
        )
        .catch(() => {
          if (sentRead.current[kind] === key) sentRead.current[kind] = '';
        });
    };
    const read = () => {
      if (!inUse()) return;
      if (reply && isUnread(reply, seen)) mark(reply, 'reply');
      if (routine && routine.seq > (seen.routineSeq ?? 0)) mark(routine, 'routine');
    };
    read();
    const stopUse = onUse(read);
    const stop = listenToChats({ onOpen: read, onEvent: () => {} });
    return () => {
      stopUse();
      stop();
    };
  }, [chat.chatId, reply?.id, reply?.attempt, reply?.status, routine?.id, assistant?.read, group?.read]);

  // Earlier messages come in above what the person reads: the message that was at the top stays where it was, also
  // while a reply below it grows.
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const showEarlier = () => {
    const first = scroller.current?.querySelector<HTMLElement>('.chat-messages > li[data-id]');
    if (first?.dataset.id) anchor.current = { id: first.dataset.id, top: first.getBoundingClientRect().top };
    void chat.earlier();
  };
  const oldest = chat.messages[0]?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when earlier messages came in.
  useLayoutEffect(() => {
    const element = scroller.current;
    const held = anchor.current;
    anchor.current = null;
    if (!element || !held) return;
    const same = element.querySelector<HTMLElement>(`.chat-messages > li[data-id="${held.id}"]`);
    if (same) element.scrollTop += same.getBoundingClientRect().top - held.top;
  }, [oldest]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the tab is opened again.
  useLayoutEffect(() => {
    const element = scroller.current;
    const top = place?.current ?? null;
    if (!element || top === null) return;
    element.scrollTop = top;
    lastTop.current = element.scrollTop;
    setBehind(true);
  }, []);

  // Follows the chat as it grows while the person reads its end, and leaves them where they are otherwise.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the chat grows.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
  }, [chat.messages.length, writing?.text.length, newest?.status, writing?.tools.length, onItsWay]);

  // The same when the room for the chat changes, as when the box below it grows or a phone's keyboard opens.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Only the newest reply shows its buttons (styles.css). A finger has no hover: a tap on an older one shows its own.
  const newestReply = chat.messages.findLast(
    (message) =>
      message.role === 'assistant' &&
      message.routine?.kind !== 'enabled' &&
      (message.status === 'streaming' || hasActions(message)),
  )?.id;
  const [tapped, setTapped] = useState<string | null>(null);
  const pointer = useRef('');
  const showActions = (target: EventTarget) => {
    const at = target as Element;
    const message = at.closest<HTMLElement>('.message.assistant');
    const id = message?.dataset.id;
    if (!id || id === newestReply) return;
    if (pointer.current === 'mouse' && matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    if (at.closest(`${OWN_USE}, label, .reply-actions`) || message.querySelector('.sheet-scrim')) return;
    if (!getSelection()?.isCollapsed) return;
    setTapped((now) => (now === id ? null : id));
  };
  // The buttons of a reply that ends at the edge of the screen come into view. The end of a longer one stays where it is.
  useEffect(() => {
    const view = scroller.current;
    const row = tapped && view?.querySelector('.message.tapped > .reply-actions');
    if (view && row && row.getBoundingClientRect().top <= view.getBoundingClientRect().bottom)
      row.scrollIntoView({ block: 'nearest' });
  }, [tapped]);

  // And when the messages change height by themselves, as when a picture loads or fails, or a picture's line comes.
  const followList = useCallback((list: HTMLOListElement | null) => {
    if (!list) return;
    const observer = new ResizeObserver(() => {
      // A chat already loaded on mount attaches its list before the surrounding scroller.
      const element = scroller.current;
      if (element && atEnd.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  // A secret found in the message as it was about to be sent; it waits for the person's choice. Editing the message
  // puts it away.
  const [caught, setCaught] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the text changes.
  useEffect(() => {
    if (!saving) setCaught(null);
  }, [draft]);

  // The message that Show in chat goes to: marked for a moment, and focused, so that a screen reader reads from it.
  const [found, setFound] = useState<{ seq: number } | null>(null);
  useEffect(() => {
    if (!found) return;
    const element = scroller.current;
    const message = element?.querySelector<HTMLElement>('.chat-messages > .found');
    if (!element || !message) return;
    atEnd.current = false;
    message.tabIndex = -1;
    message.focus({ preventScroll: true });
    // Pictures above it that load late do not push it away, until the person does anything: moves the chat, writes, sends. Safari does not hold the
    // place by itself.
    const hold = () => message.scrollIntoView({ block: 'start' });
    hold();
    const observer = new ResizeObserver(hold);
    if (message.parentElement) observer.observe(message.parentElement);
    const moves = ['wheel', 'touchmove', 'pointerdown', 'keydown'];
    const release = () => observer.disconnect();
    for (const move of moves) document.addEventListener(move, release, { passive: true });
    const timer = setTimeout(() => setFound(null), 3000);
    return () => {
      clearTimeout(timer);
      release();
      for (const move of moves) document.removeEventListener(move, release);
    };
  }, [found]);

  const results = useCommandResults(chat.chatId, assistant, chat.deletedThrough, chat.reset, me, {
    load: chat.loadBack,
    show: (seq) => setFound({ seq }),
  });
  const pickerMenu = useCommandMenu(
    box,
    // A group's chat has no commands yet.
    group ? '' : draft,
    setDraft,
    // Stopping the reply never depends on the draft's files or a pending command such as /compact.
    (command) => chat.phase !== 'ready' || chat.busy || (command !== 'stop' && (isUploading(attached) || results.busy)),
    (command, argument) => {
      if (!assistant) return;
      // A command consumes only the words. Navigation can unmount this chat before the draft effect runs.
      keepDraft(assistant.id, { text: '', attached });
      if (command === 'files') navigate(`/s/${assistant.spaceId}/a/${assistant.id}/files`);
      else if (command === 'settings') navigate(`/settings/assistant/${assistant.id}/profile`);
      else if (command === 'stop') {
        if (writing) void stop();
        else results.notice(t('chat.commands.noReply'));
      } else void results.run(command, argument);
    },
  );

  const mentionMenu = useMentionMenu(box, draft, setDraft, named, Boolean(group));
  const writingId = writing?.id;
  const writingAttempt = writing?.attempt;
  const answerNow = useMemo(
    () =>
      writingId && writingAttempt
        ? async (callId: string) => {
            await api('POST', `/api/chats/${chat.chatId}/messages/${writingId}/answer-now`, {
              attempt: writingAttempt,
              callId,
            });
          }
        : null,
    [chat.chatId, writingId, writingAttempt],
  );
  const putInBox = useCallback((text: string) => {
    setDraft((old) => (old.trim() ? `${old.trimEnd()}\n${text}` : text));
  }, []);
  // Reply to another assistant's answer: its name goes at the start of the message, in place of another.
  const replyTo = useMemo(
    () =>
      team?.length
        ? {
            can: (id: string) => team.some((member) => member.id === id),
            reply: (id: string) => {
              const member = team.find((each) => each.id === id);
              if (!member) return;
              setDraft((old) => {
                const text = old.trimStart();
                const named = [...team]
                  .sort((a, b) => b.label.length - a.label.length)
                  .find((each) => text.toLowerCase().startsWith(`@${each.label.toLowerCase()} `));
                return `@${member.label} ${named ? text.slice(named.label.length + 2) : text}`;
              });
              box.current?.focus();
            },
          }
        : null,
    [team],
  );

  // `anyway`: the person chose to send a message that looks like it holds a secret.
  async function submit(event?: FormEvent, anyway = false) {
    event?.preventDefault();
    if (pickerMenu.isCommand) return pickerMenu.submit();
    if (!canSend) return;
    const text = draft.trim();
    const answers = replyingTo;
    if (!anyway) {
      const found = secretIn(text);
      if (found) {
        setCaught(found);
        return;
      }
    }
    setCaught(null);
    // The box keeps the message and its files when the person says Not now.
    const asked = askAi();
    if (asked && !(await asked)) return;
    const files = ready;
    const kept = attached.filter((item) => item.file !== null);
    const taken = ideas;
    ideasKnown.current.clear();
    atEnd.current = true;
    haptic('light');
    // The box empties at once, for the next message. A message that was not sent comes back with its files, unless
    // something was written or attached meanwhile. Refused files are not sent, and go.
    const release = holdDropped(ownerId);
    setDraft('');
    setAttached(() => []);
    setIdeas([]);
    setAttachProblem(null);
    setPhotosDenied(false);
    voice?.sent();
    setReplyingTo(null);
    box.current?.focus();
    setSending({ text, files, after: newest?.seq ?? 0, ...(answers && { quote: quoteOf(answers) }) });
    setActing('send');
    const sent = await chat.send(
      text,
      files.map((file) => file.id),
      answers?.id,
      taken,
    );
    setActing(null);
    setSending(null);
    // The Ideas page and its number on the side menu no longer show what was taken up.
    if (sent && taken.length > 0) void forgetIdeas(queryClient);
    if (!sent && left.current) {
      // The person went to another page meanwhile: the box they come back to holds the message, unless they wrote there.
      keepDraft(ownerId, afterRefusal(draftOf(ownerId), { text, attached: kept, ideas: taken }));
    } else if (!sent) {
      const back = afterRefusal(now.current, { text, attached: kept, ideas: taken });
      setDraft(back.text);
      setAttached(() => back.attached);
      setIdeas(back.ideas ?? []);
      setReplyingTo((later) => later ?? answers);
    }
    release();
  }

  async function stop() {
    if (!writing || chat.busy) return;
    setActing('stop');
    await chat.stop(writing);
    setActing(null);
  }

  // On a computer Enter sends and Shift+Enter makes a new line, unless the person chose the new line for Enter. An iPad's own keyboard says Shift for its capitals, which
  // it starts by itself after a sentence: only a Shift key that was pressed counts.
  const shift = useRef(false);
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    shift.current = event.key === 'Shift' || (event.shiftKey && shift.current);
    if (mentionMenu.keyDown(event)) return;
    if (pickerMenu.keyDown(event)) return;
    // A command is one line: Enter chooses and runs it everywhere.
    const enterIsLine = !pickerMenu.isCommand && (returnMakesLine() || !me.user.enterSends);
    const line = enterIsLine ? !event.ctrlKey && !event.metaKey : shift.current;
    if (event.key === 'Enter' && !line && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
    // Esc stops the reply being written, and keeps what is in the box.
    if (event.key === 'Escape' && writing && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void stop();
    }
  }

  // One button: Stop while a reply is being written and the box is empty, Send otherwise (a message sent while a reply
  // is written joins its task or waits for it).
  const stopping = writing && draft.trim() === '' && attached.length === 0 && acting !== 'send';
  const problem = pickerMenu.error ?? attachProblem ?? chat.problem;
  const sendLabel = pickerMenu.isCommand ? t('chat.commands.run') : t('chat.send');
  // A picture waits for a model that cannot see it: the person is told before sending, and may send it anyway.
  const cannotSee = showsCannotSee(chat.seesImages, attached);
  // Files that only the assistant's computer can open, and refused ones that it could once it is on.
  const onComputer = attached.flatMap((item) => (item.file && isUnreadable(item.file.kind) ? [item.name] : []));
  const computerOff = attached.some((item) => item.computerOff);

  // A chat with no messages yet: an assistant says hello, with ideas to start with.
  const fresh = chat.phase === 'ready' && chat.messages.length === 0 && !onItsWay;
  const start = (text: string) => {
    setDraft(text);
    const element = box.current;
    element?.focus();
    // Once the box shows the text, the person goes on where it ends.
    requestAnimationFrame(() => element?.setSelectionRange(text.length, text.length));
  };

  const away = draft !== '' || attached.length > 0;
  const starters = fresh && assistant && (
    <Starters key={assistant.id} assistantId={assistant.id} away={away} onChoose={start} />
  );

  const drop = useFileDrop((files, folders) => {
    void attach(files);
    if (folders.length > 0) setAttachProblem(t('files.noFolders'));
    box.current?.focus();
  }, chat.phase !== 'ready');

  return (
    <div className={`chat ${fresh && assistant ? 'fresh' : ''}`} {...drop.zone}>
      {drop.over && <DropHint text={t('files.dropToAttach')} />}
      <div className="chat-body">
        <section
          ref={scroller}
          className="chat-scroll"
          // The chat scrolls by itself, so the keyboard can reach it, and it has a name.
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must be reachable by keyboard.
          tabIndex={0}
          aria-label={group ? t('groups.chatOf', { name: ownerName }) : t('chat.chatWith', { name: ownerName })}
          onScroll={(event) => {
            const element = event.currentTarget;
            const near = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_END;
            // Only the person moving up leaves the end: the chat growing below it, as when a picture loads, can bring
            // a scroll before it is followed.
            const up = element.scrollTop < lastTop.current;
            lastTop.current = element.scrollTop;
            atEnd.current = near || (atEnd.current && !up);
            setBehind(!atEnd.current);
            if (place) place.current = atEnd.current ? null : element.scrollTop;
          }}
        >
          {chat.phase === 'loading' && (
            <Loading shape="chat" label={t('chat.opening', { name: ownerName })} kite={assistant?.kite} page />
          )}
          {chat.phase === 'failed' && (
            <PageState icon={CloudOff} tone="warning" title={t('chat.loadFailed')} text={chat.error} alert>
              <Button variant="primary" onClick={chat.reload}>
                {t('chat.tryAgain')}
              </Button>
            </PageState>
          )}
          {fresh && assistant && (
            <div className="chat-hello">
              <AssistantMark assistant={assistant} size="large" />
              <div className="tight">
                <h2>{t('chat.hello.title', { person: me.user.name.trim().split(/\s+/)[0] ?? '', name: ownerName })}</h2>
                <p className="supporting">{assistant.about.trim() || t('chat.hello.start')}</p>
              </div>
            </div>
          )}
          {fresh && group && (
            <div className="chat-empty">
              <span className="group-marks">
                {group.members.map((member) => (
                  <AssistantMark key={member.id} assistant={{ ...member, newest: null }} size="small" />
                ))}
              </span>
              <h2>{ownerName}</h2>
              {members?.[0] && (
                <p className="supporting">
                  {members.length > 1 ? t('groups.emptyHint') : t('groups.emptyHintOne', { name: members[0].label })}
                </p>
              )}
            </div>
          )}
          {chat.phase === 'ready' && chat.hasEarlier && (
            <div className="chat-earlier">
              <Button busy={chat.loadingEarlier} onClick={showEarlier}>
                {t('chat.showEarlier')}
              </Button>
            </div>
          )}
          {(chat.messages.length > 0 || onItsWay) && (
            <Mentionables.Provider value={named}>
              <OpenFile.Provider value={setPreviewing}>
                <Approvals.Provider value={approvals}>
                  <ChatAssistant.Provider value={assistant?.id ?? null}>
                    <ReplyTo.Provider value={replyTo}>
                      <AnswerNow.Provider value={answerNow}>
                        <PutInBox.Provider value={putInBox}>
                          <PictureAddresses.Provider value={pictures}>
                            {/* biome-ignore lint/a11y/useKeyWithClickEvents: the keys reach the buttons themselves, which then show. */}
                            <ol
                              ref={followList}
                              className="chat-messages"
                              onPointerDown={(event) => {
                                pointer.current = event.pointerType;
                              }}
                              onClick={(event) => showActions(event.target)}
                            >
                              {chat.messages.flatMap((message) =>
                                // The notice that a plugin was enabled is for the assistant: the card says it to the person.
                                message.routine?.kind === 'enabled'
                                  ? []
                                  : [
                                      <li
                                        key={message.id}
                                        data-id={message.id}
                                        className={`message ${message.role}${message.seq === found?.seq ? ' found' : ''}${message.id === newestReply ? ' newest-reply' : message.id === tapped ? ' tapped' : ''}`}
                                      >
                                        {message.role === 'user' ? (
                                          <>
                                            {message.quote && (
                                              <Quote
                                                label={t('groups.quoteOf', {
                                                  name: isolate(writerName(message.quote.assistantId)),
                                                })}
                                                text={message.quote.text}
                                              />
                                            )}
                                            {message.files && (
                                              <MessageFiles files={message.files} onOpen={setPreviewing} />
                                            )}
                                            {message.text !== '' && (
                                              <div className="bubble">
                                                <p dir={dirOf(message.text)}>
                                                  <WithMentions text={message.text} team={named} start={!group} />
                                                </p>
                                              </div>
                                            )}
                                            {message.delivery && !group && (
                                              <p className="message-note">
                                                {message.delivery === 'joined' ? t('chat.joined') : t('chat.waiting')}
                                              </p>
                                            )}
                                            {message.delivery === 'waiting' && group && writing && (
                                              <p className="message-note">
                                                {t('groups.waiting', { name: writerName(writing.assistantId) })}
                                              </p>
                                            )}
                                            {message.chosen && chosenNote(message.chosen)}
                                          </>
                                        ) : (
                                          <>
                                            {group && (
                                              <p className="reply-writer">
                                                {group.members
                                                  .filter((member) => member.id === message.assistantId)
                                                  .map((member) => (
                                                    <AssistantMark
                                                      key={member.id}
                                                      assistant={{
                                                        ...member,
                                                        newest: markAbove(message),
                                                      }}
                                                      size="small"
                                                    />
                                                  ))}
                                                <bdi>{writerName(message.assistantId)}</bdi>
                                              </p>
                                            )}
                                            {/* In a group, a reply's lines link to the pages of the member that wrote it. */}
                                            <ChatAssistant.Provider
                                              value={
                                                group
                                                  ? (group.members.find((member) => member.id === message.assistantId)
                                                      ?.id ?? null)
                                                  : (assistant?.id ?? null)
                                              }
                                            >
                                              <MemberScreen group={group}>
                                                <Reply
                                                  message={message}
                                                  name={group ? writerName(message.assistantId) : ownerName}
                                                  writer={writerOf(message)}
                                                  current={
                                                    (group
                                                      ? latest(message)
                                                      : message === newest || unasked(message)) && !onItsWay
                                                  }
                                                  wentOn={wentOn}
                                                  onRetry={
                                                    (group ? retryable(message) : message === newest) && !chat.busy
                                                      ? () => void chat.retry(message)
                                                      : undefined
                                                  }
                                                  onKeepGoing={
                                                    message === newest && message.continuable
                                                      ? () => void chat.keepGoing(message)
                                                      : undefined
                                                  }
                                                  busy={chat.busy}
                                                  onSnooze={(choice) => chat.snooze(message, choice)}
                                                />
                                              </MemberScreen>
                                            </ChatAssistant.Provider>
                                            {message.id === lastReply && (
                                              <p className="message-note">{t('groups.lastReply')}</p>
                                            )}
                                            {message.status !== 'streaming' &&
                                              message.tools.some((call) => call.name === 'ask_assistant') &&
                                              chat.chatId && <AskCost chatId={chat.chatId} message={message} />}
                                            {hasActions(message) && (
                                              <ReplyActions
                                                message={message}
                                                scope={writerOf(message) ? { userId: me.user.id, spaceId } : null}
                                                savedId={saved ? (saved.get(message.id) ?? null) : undefined}
                                                timeZone={me.user.timeZone ?? undefined}
                                                readAloud={canReadAloud(me.readAloud) ? readAloud : null}
                                                voice={writerOf(message)?.voice ?? null}
                                                announce={setAnnounce}
                                                reply={
                                                  group && {
                                                    label: replyToLabel(message.assistantId),
                                                    start: () => {
                                                      setReplyingTo(message);
                                                      box.current?.focus();
                                                    },
                                                  }
                                                }
                                              />
                                            )}
                                          </>
                                        )}
                                      </li>,
                                      ...(chat.summary?.throughSeq === message.seq
                                        ? [
                                            <li key="summary" className="chat-divider">
                                              {group
                                                ? t('groups.summarized')
                                                : t('chat.summarized', { name: ownerName })}
                                            </li>,
                                          ]
                                        : []),
                                    ],
                              )}
                              {onItsWay && (
                                <li className="message user">
                                  {onItsWay.quote && (
                                    <Quote
                                      label={t('groups.quoteOf', {
                                        name: isolate(writerName(onItsWay.quote.assistantId)),
                                      })}
                                      text={onItsWay.quote.text}
                                    />
                                  )}
                                  <MessageFiles files={onItsWay.files} />
                                  {onItsWay.text !== '' && (
                                    <div className="bubble">
                                      <p dir={dirOf(onItsWay.text)}>
                                        <WithMentions text={onItsWay.text} team={named} start={!group} />
                                      </p>
                                    </div>
                                  )}
                                  {choosing && <p className="message-note">{t('groups.choosing')}</p>}
                                </li>
                              )}
                            </ol>
                          </PictureAddresses.Provider>
                        </PutInBox.Provider>
                      </AnswerNow.Provider>
                    </ReplyTo.Provider>
                  </ChatAssistant.Provider>
                </Approvals.Provider>
              </OpenFile.Provider>
            </Mentionables.Provider>
          )}
          {chat.phase === 'ready' && owner && (
            <FileNotices assistant={owner} group={Boolean(group)} onFilesChanged={chat.reload} />
          )}
        </section>
        {behind && (
          <button
            type="button"
            className="icon-button jump-latest"
            aria-label={t('chat.jumpToLatest')}
            title={t('chat.jumpToLatest')}
            onClick={() => {
              const element = scroller.current;
              if (!element) return;
              atEnd.current = true;
              if (place) place.current = null;
              element.scrollTop = element.scrollHeight;
              setBehind(false);
            }}
          >
            <ArrowDown size={18} aria-hidden="true" />
          </button>
        )}
        {pickerMenu.menu}
        {mentionMenu.menu}
      </div>
      {/* Always there, so that a screen reader hears the words when they come. */}
      <p role="status" className="visually-hidden">
        {writing
          ? t('chat.replying', { name: group ? writerName(writing.assistantId) : ownerName })
          : choosing
            ? t('groups.choosing')
            : ''}
      </p>
      <p role="status" className="visually-hidden">
        {announce}
      </p>
      {cannotSee && assistant && <CannotSee assistant={assistant} elsewhere={chat.imagesElsewhere === true} />}
      {onComputer.length > 0 && assistant && (
        <div className="composer-notice">
          <Notice>
            <p>
              {onComputer.length === 1 ? (
                <Trans
                  i18nKey="files.namedOnlyOnComputer"
                  values={{ name: assistant.name, file: onComputer[0] ?? '' }}
                  components={{ name: <bdi />, file: <bdi /> }}
                />
              ) : (
                <Trans
                  i18nKey="files.someOnlyOnComputer"
                  count={onComputer.length}
                  values={{ name: assistant.name }}
                  components={{ name: <bdi /> }}
                />
              )}
            </p>
          </Notice>
        </div>
      )}
      {(computerOff || computerOn) && assistant && (
        <div className="composer-notice">
          <ComputerNeeded
            assistantId={assistant.id}
            name={assistant.name}
            on={!computerOff}
            onTurnedOn={() => {
              setAttached((list) => list.filter((item) => !item.computerOff));
              setComputerOn(true);
            }}
          />
        </div>
      )}
      {results.feedback}
      {(pickerMenu.hint || noCommands) && (
        <p role="status" className="supporting composer-problem">
          {noCommands ? t('groups.noCommands') : pickerMenu.hint}
        </p>
      )}
      {caught && (
        <SecretCaught
          name={ownerName}
          // What the vault keeps is not in a group's chat yet.
          onSave={group ? undefined : () => setSaving(true)}
          onSend={() => void submit(undefined, true)}
        />
      )}
      {saving && caught && (
        <SaveSecretDialog
          spaceId={spaceId}
          value={caught}
          onClose={() => setSaving(false)}
          onSaved={(title) => {
            setSaving(false);
            setCaught(null);
            setDraft((old) => old.split(caught).join(t('chat.secret.placeholder', { title })));
            box.current?.focus();
          }}
        />
      )}
      {problem && (
        <p className="field-error composer-problem" role="alert">
          {problem}
        </p>
      )}
      {photosDenied && (
        <div className="row composer-problem">
          <p className="field-error" role="alert">
            {t('chat.photos.denied')}
          </p>
          <Button onClick={() => void window.yanaPhone?.call('settings').catch(() => {})}>
            {t('chat.voice.settings')}
          </Button>
        </div>
      )}
      {voice?.problem && (
        <div className="row composer-problem">
          <p className="field-error" role="alert">
            {voice.problem.text}
          </p>
          {voice.again && <Button onClick={voice.again}>{t('pageState.tryAgain')}</Button>}
          {voice.problem.settings && <Button onClick={voice.openSettings}>{t('chat.voice.settings')}</Button>}
        </div>
      )}
      <form
        ref={bottomBar}
        className={`composer ${attached.length > 0 || replyingTo ? 'with-file' : ''} ${voice && voice.state !== 'off' ? 'speaking' : ''}`}
        onSubmit={submit}
      >
        {voice && voice.state !== 'off' && <VoiceBar voice={voice} />}
        {replyingTo && (
          <div className="composer-file composer-reply">
            <Quote label={replyingToLabel(replyingTo.assistantId)} text={quoteOf(replyingTo).text} />
            <button
              type="button"
              className="icon-button"
              aria-label={t('groups.cancelReply')}
              title={t('groups.cancelReply')}
              onClick={() => {
                setReplyingTo(null);
                box.current?.focus();
              }}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        {attached.length > 0 && (
          <ul className="composer-file" aria-label={t('files.attachedList', { count: attached.length })}>
            {attached.map((item) => (
              <li key={item.key} className="composer-chip">
                <AttachChip
                  name={item.name}
                  kind={item.file?.kind ?? null}
                  fileId={item.file?.id ?? null}
                  uploading={item.file === null && item.error === null}
                  error={item.error}
                  onOpen={item.file ? () => item.file && setPreviewing(item.file) : undefined}
                  onRemove={() => {
                    takeOff(ownerId, item);
                    box.current?.focus();
                  }}
                />
              </li>
            ))}
          </ul>
        )}
        {recentPhotos}
        <button
          ref={paperclip}
          type="button"
          className="icon-button composer-attach"
          aria-label={t('files.attach')}
          title={t('files.attach')}
          disabled={chat.phase !== 'ready'}
          onClick={() => {
            setPhotosDenied(false);
            picker.current?.click();
          }}
        >
          <Paperclip size={18} aria-hidden="true" />
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            const picked = [...(event.target.files ?? [])];
            // The same files can be picked again.
            event.target.value = '';
            void attach(picked);
          }}
        />
        <MessageBox
          ref={box}
          team={named}
          start={!group}
          oneLineHint={Boolean(group)}
          aria-label={group ? t('groups.message', { name: ownerName }) : t('chat.message', { name: ownerName })}
          placeholder={group ? t('groups.placeholder') : t('chat.messagePlaceholder', { name: ownerName })}
          value={draft}
          disabled={chat.phase !== 'ready'}
          {...(mentionMenu.visible ? mentionMenu.input : pickerMenu.input)}
          onFocus={() => {
            pickerMenu.input.onFocus();
            mentionMenu.input.onFocus();
            warmUp();
          }}
          onBlur={() => {
            pickerMenu.input.onBlur();
            mentionMenu.input.onBlur();
          }}
          onChange={(text, back) => {
            draftBack.current = back === true;
            warmUp();
            results.clearNotice();
            pickerMenu.change(text);
            mentionMenu.change();
          }}
          onKeyDown={onKeyDown}
          // Pictures on the clipboard become files of the message; text is pasted as usual, also beside them.
          onPaste={(event) => {
            const paste = readPaste(
              [...event.clipboardData.files],
              event.clipboardData.getData('text/plain'),
              new Date(),
            );
            if (paste.keepFromBox) event.preventDefault();
            if (paste.images.length > 0) void attach(paste.images);
          }}
        />
        {voice && (
          <button
            type="button"
            className="icon-button composer-attach"
            aria-label={t('chat.voice.start')}
            title={t('chat.voice.start')}
            disabled={chat.phase !== 'ready'}
            onClick={speak}
          >
            <Mic size={18} aria-hidden="true" />
          </button>
        )}
        {stopping ? (
          <Button
            aria-label={t('chat.stop')}
            title={t('chat.stopHint')}
            busy={chat.busy && acting === 'stop'}
            disabled={chat.busy}
            onClick={() => void stop()}
          >
            {!(chat.busy && acting === 'stop') && <Square size={14} fill="currentColor" aria-hidden="true" />}
          </Button>
        ) : (
          <Button
            type="submit"
            variant="primary"
            aria-label={sendLabel}
            title={
              me.user.enterSends || returnMakesLine() || pickerMenu.isCommand
                ? sendLabel
                : t('chat.sendWith', { keys: isolate(SEND_KEYS) })
            }
            busy={chat.busy && acting === 'send'}
            disabled={pickerMenu.isCommand ? pickerMenu.disabled : !canSend}
          >
            {!(chat.busy && acting === 'send') && <SendHorizontal size={16} className="flip-rtl" aria-hidden="true" />}
          </Button>
        )}
      </form>
      {fresh &&
        assistant &&
        // The first thing to do with a new main assistant is to connect what the person uses; a cleared chat has ideas.
        (assistant.isMain && !assistant.deletedThrough ? (
          <FirstPlugins key={assistant.id} assistant={assistant} away={away}>
            {starters}
          </FirstPlugins>
        ) : (
          starters
        ))}
      {results.dialogs}
      <FilePreview
        file={previewing}
        onClose={() => setPreviewing(null)}
        // A file already on the message has nothing to add.
        onUse={
          attached.some((item) => item.file?.id === previewing?.id)
            ? undefined
            : (file) => {
                setPreviewing(null);
                putOnMessage(file);
              }
        }
      />
    </div>
  );
}

type Writer = Pick<AssistantView, 'id' | 'kite' | 'photo'>;

// A reply in its pieces, with the steps of each and the line that says what the assistant does now.
export function replySteps(message: ChatMessage) {
  const kind = message.routine?.kind;
  const pieces =
    kind === 'answered' || kind === 'job' ? [] : replyPieces(message.text, kind === 'video' ? [] : message.tools);
  // While the reply is written, its growing end shows with its unfinished Markdown settled (stream-tail.ts).
  const growing = message.status === 'streaming' ? pieces.at(-1) : undefined;
  if (growing?.kind === 'text') growing.text = settleTail(growing.text);
  const { shownWith, folded } = pictureGalleries(message);
  const picturesOf = (call: ToolCall) => (shownWith.has(call.id) ? (folded ? 'folded' : 'open') : 'none');
  const showsPictures = (call: ToolCall) => picturesOf(call) === 'open';
  const writing = message.status === 'streaming';
  const steps = pieces.map((piece) => (piece.kind === 'tools' ? foldSteps(piece.calls, showsPictures, writing) : []));
  // The one line that says what the assistant does now.
  const live = writing ? liveSteps(steps, showsPictures) : undefined;
  // Still writing, with nothing that shows it: no text since the last call, and no call running or waiting for the
  // person.
  const waiting =
    writing &&
    pieces.at(-1)?.kind !== 'text' &&
    !message.tools.some((call) => call.status === 'running' || call.status === 'waiting');
  // `moves`: a line of the reply shows the assistant's moving mark.
  return { pieces, steps, live, waiting, picturesOf, moves: Boolean(live) || waiting };
}

// What the mark above a group's reply shows: Needs you while a call waits for the person; else Working, but still while
// the reply's live line has the moving mark.
export function markAbove(message: ChatMessage) {
  const needsYou = needsYouOf(message);
  return message.status === 'streaming' && (needsYou || !replySteps(message).moves) ? { ...message, needsYou } : null;
}

// What the assistant wrote, and how it ended. `onRetry`: this reply can be tried again now.
export function Reply({
  message,
  name,
  writer,
  current = false,
  wentOn,
  onRetry,
  onKeepGoing,
  busy = false,
  onSnooze,
}: {
  message: ChatMessage;
  name: string;
  // The assistant that writes it, whose mark moves while it works; missing once that assistant is deleted.
  writer?: Writer;
  current?: boolean;
  // The plugin cards after which the assistant went on by itself.
  wentOn?: Set<string>;
  onRetry?: () => void;
  onKeepGoing?: () => void;
  // A request of the chat is on its way: Keep going shows that it is.
  busy?: boolean;
  // `null` cancels the snooze of a reminder.
  onSnooze?: (choice: SnoozeChoice | null) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const { spaceId } = useParams();
  const [snoozing, setSnoozing] = useState(false);
  const snooze = async (choice: SnoozeChoice | null) => {
    if (!onSnooze) return;
    setSnoozing(true);
    try {
      await onSnooze(choice);
    } finally {
      setSnoozing(false);
    }
  };
  // A background ask that ended shows as its line, with the answer folded under it, not as text of its own.
  const answered = message.routine?.kind === 'answered' ? message.routine : null;
  // So does a background job, with its command and the end of its output.
  const job = message.routine?.kind === 'job' ? message.routine : null;
  // A video that ended: what it shows and the video, or why there is none. Its call is no line of its own.
  const video = message.routine?.kind === 'video' ? message.routine : null;
  const { pieces, steps, live, waiting, picturesOf } = replySteps(message);
  // For a Needs you card: the newest picture of the screen that the reply took before it.
  const shots = new Map<string, string>();
  let lastShot: string | undefined;
  for (const call of message.tools) {
    if (lastShot) shots.set(call.id, lastShot);
    if (call.screenPicture) lastShot = call.screenPicture;
  }
  // The files the assistant handed back, as cards under what it wrote.
  const shared = sharedFiles(message);
  const madeHere = madeIn(message);
  const openFile = useContext(OpenFile);
  const chatAssistant = useContext(ChatAssistant);
  if (message.routine?.kind === 'vault') {
    const { spaceId, itemId, title, expires, document } = message.routine;
    return (
      <Notice tone="warning">
        <div className="stack-8">
          <strong className="reminder-text">
            <Trans i18nKey="vault.reminder.title" values={{ title }} components={{ title: <bdi /> }} />
          </strong>
          <p>
            {t(
              document === 'passport'
                ? 'vault.reminder.passport'
                : document
                  ? 'vault.reminder.document'
                  : 'vault.reminder.body',
              {
                date: formatDate(`${expires}T00:00:00Z`, { timeZone: 'UTC', dateStyle: 'long' }),
              },
            )}
          </p>
          <Link to={`/settings/space/${spaceId}/vault/${itemId}`}>{t('vault.reminder.open')}</Link>
        </div>
      </Notice>
    );
  }
  if (message.routine?.kind === 'account') return <AccountNotice notice={message.routine} />;
  if (message.routine?.kind === 'failure') {
    const { name: taskName, reason, paused, assistantId, routineId } = message.routine;
    return (
      <Notice tone="warning">
        <div className="stack-8">
          <strong className="reminder-text" dir="auto">
            {isToolFailure(reason)
              ? taskName
                ? t('routines.plugin.failureName', { name: taskName })
                : t('routines.plugin.failureTitle')
              : isPageFailure(reason)
                ? taskName
                  ? t('routines.page.failureName', { name: taskName })
                  : t('routines.page.failureTitle')
                : taskName
                  ? t('routines.failureName', { name: taskName })
                  : t('routines.failureTitle')}
          </strong>
          <p>{t(`routines.failure.${reason}`)}</p>
          {isPageFailure(reason) || isToolFailure(reason) ? (
            <p>
              {t(
                paused
                  ? isToolFailure(reason)
                    ? 'routines.plugin.pausedHint'
                    : 'routines.page.pausedHint'
                  : isToolFailure(reason)
                    ? 'routines.plugin.goesOn'
                    : 'routines.page.goesOn',
              )}
            </p>
          ) : (
            paused && <p>{t('routines.autoPaused')}</p>
          )}
          <Link to={`${assistantTab(spaceId, assistantId, 'routines')}#${routineId}`}>
            {t('settings.pages.assistant.routines')}
          </Link>
        </div>
      </Notice>
    );
  }
  // A routine's run asks before it acts: its card, and the call's line once it is answered.
  if (message.routine?.kind === 'asks')
    return (
      <div className="stack-8">
        <p className="message-note">
          <Play size={16} aria-hidden="true" />
          <span className="reminder-text">
            {message.routine.name ? t('routines.namedResult', { name: message.routine.name }) : t('routines.asks')}
          </span>
        </p>
        <ul className="tool-lines">
          {message.tools.map((call) => (
            <ToolLine key={call.id} call={call} />
          ))}
        </ul>
      </div>
    );
  if (message.routine?.kind === 'reminder') {
    const { dueAt, timeZone, snoozed, snoozedUntil, snoozeZone } = message.routine;
    const late = Date.parse(message.createdAt) >= Date.parse(dueAt) + 60_000;
    return (
      <>
        <p className="message-note">
          <Bell size={16} aria-hidden="true" />
          {late
            ? t(snoozed ? 'routines.snooze.late' : 'routines.lateReminder', {
                when: reminderTime(dueAt, timeZone),
              })
            : snoozed
              ? t('routines.snooze.copy')
              : t('routines.reminder')}
        </p>
        <p className="reminder-text" dir="auto">
          {message.text}
        </p>
        {onSnooze && (
          <div className="snooze">
            {snoozedUntil && (
              <p className="message-note">
                <Clock size={16} aria-hidden="true" />
                {t('routines.snooze.until', {
                  when: reminderTime(snoozedUntil, snoozeZone ?? timeZone),
                })}
              </p>
            )}
            {snoozedUntil ? (
              <Button
                variant="tonal"
                className="small"
                busy={snoozing}
                disabled={busy}
                onClick={() => void snooze(null)}
              >
                {t('routines.snooze.cancel')}
              </Button>
            ) : snoozing ? (
              <Button variant="tonal" className="small" busy>
                {t('routines.snooze.label')}
              </Button>
            ) : (
              <MenuButton
                label={t('routines.snooze.label')}
                className="button tonal small"
                placement="auto"
                trigger={
                  <>
                    <Clock size={16} aria-hidden="true" />
                    {t('routines.snooze.label')}
                  </>
                }
              >
                {(close) =>
                  SNOOZE_CHOICES.map((choice) => (
                    <button
                      key={choice}
                      type="button"
                      role="menuitem"
                      className="menu-item"
                      disabled={busy}
                      onClick={() => {
                        close();
                        void snooze(choice);
                      }}
                    >
                      {t(`routines.snooze.${choice}`)}
                    </button>
                  ))
                }
              </MenuButton>
            )}
          </div>
        )}
      </>
    );
  }
  const why = message.error
    ? saidText({ message: message.error, textKey: message.errorKey, textValues: message.errorValues })
    : t('chat.failed');
  const mark = writer ? (
    // Only its look and this reply: a routine of the assistant that waits for the person is not what the line is about.
    <AssistantMark
      assistant={{ id: writer.id, kite: writer.kite, photo: writer.photo, newest: message }}
      size="small"
    />
  ) : (
    <WorkingKite size="small" />
  );
  const callLine = (call: ToolCall) =>
    call.aboutYou ? (
      <AboutYouCard key={call.aboutYou.id} card={call.aboutYou} writer={name} />
    ) : call.pluginSuggestion && chatAssistant ? (
      <PluginCard
        key={call.pluginSuggestion.id}
        card={call.pluginSuggestion}
        assistantId={chatAssistant}
        run={message.routine?.kind === 'work'}
        went={wentOn?.has(call.pluginSuggestion.id)}
      />
    ) : call.skillSuggestion && chatAssistant ? (
      <SkillCard key={call.skillSuggestion.id} card={call.skillSuggestion} assistantId={chatAssistant} />
    ) : call.skillRemoval ? (
      <SkillRemovalCard key={call.skillRemoval.id} card={call.skillRemoval} messageId={message.id} />
    ) : call.ask?.question ? (
      // Stopped or failed, the reply asked no one.
      message.status === 'stopped' || message.status === 'failed' ? null : (
        <MemberAsk key={call.id} name={name} ask={call.ask} />
      )
    ) : call.proposal && message.status !== 'streaming' ? (
      <RoutineCard
        key={call.proposal.id}
        proposal={call.proposal}
        name={name}
        replyId={message.id}
        active={current && message.status === 'complete' && !message.continuable}
      />
    ) : (
      <ToolLine key={call.id} call={call} shot={shots.get(call.id)} writer={name} pictures={picturesOf(call)} />
    );
  return (
    <>
      {message.routine?.kind === 'ask' && (
        <>
          <p className="message-note">
            <MessagesSquare size={16} aria-hidden="true" />
            <span className="reminder-text">
              <Trans
                i18nKey={message.routine.direct ? 'chat.askedDirect' : 'chat.asked'}
                values={{ name: message.routine.fromName }}
                components={{ name: <bdi /> }}
              />
            </span>
          </p>
          <AskTask task={message.routine.task} />
        </>
      )}
      {answered && (
        <ul className="tool-lines">
          <CallLine
            call={{
              id: answered.askId,
              name: 'ask_assistant',
              offset: 0,
              status: answered.failed ? 'failed' : 'done',
              summary: t(answered.failed ? 'chat.background.failed' : 'chat.background.finished', {
                name: answered.name,
                task: shortTask(answered.task),
              }),
              ask: { assistantId: answered.assistantId, name: answered.name, answer: message.text },
            }}
          />
          {answered.failed && <li className="tool-line-query supporting">{answered.failed}</li>}
        </ul>
      )}
      {job && (
        <ul className="tool-lines">
          <CallLine
            call={{
              id: job.jobId,
              name: 'computer_run',
              offset: 0,
              status: 'done',
              summary: t(
                job.ended === 'lost'
                  ? 'chat.job.lost'
                  : job.ended || job.exitCode !== 0
                    ? 'chat.job.failed'
                    : 'chat.job.finished',
                { command: `\`${shortTask(job.command)}\`` },
              ),
              computer: { command: job.command, exitCode: job.exitCode, output: job.output, ended: job.ended },
            }}
          />
          {job.waits && <li className="tool-line-query supporting">{t('chat.job.waits', { name })}</li>}
        </ul>
      )}
      {video?.failed && (
        <ul className="tool-lines">
          <CallLine
            call={{
              id: video.videoId,
              name: 'generate_video',
              offset: 0,
              status: 'failed',
              summary: t('chat.video.failed', { name: video.name }),
            }}
          />
          <li className="tool-line-query supporting">{video.failed}</li>
        </ul>
      )}
      {message.routine?.kind === 'review' && (
        <p className="message-note">
          <History size={16} aria-hidden="true" />
          <span className="reminder-text">{t('chat.review')}</span>
        </p>
      )}
      {message.routine?.kind === 'work' && (
        <p className="message-note">
          <Play size={16} aria-hidden="true" />
          <span className="reminder-text">
            {message.routine.name ? t('routines.namedResult', { name: message.routine.name }) : t('routines.result')}
          </span>
        </p>
      )}
      {message.routine?.kind === 'work' &&
        message.routine.dueAt &&
        message.routine.startedAt &&
        Date.parse(message.routine.startedAt) >= Date.parse(message.routine.dueAt) + 60_000 && (
          <p className="message-note">
            {t('routines.lateWork', {
              date: formatDate(message.routine.dueAt, {
                timeZone: message.routine.timeZone,
                dateStyle: 'medium',
                timeStyle: 'short',
              }),
              zone: message.routine.timeZone,
            })}
          </p>
        )}
      {pieces.map((piece, index) =>
        piece.kind === 'text' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of a reply only grow at the end.
          <Markdown key={index} text={piece.text} />
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above.
          <ul key={index} className="tool-lines">
            {steps[index]?.flatMap((calls) =>
              calls.length > 1 || calls === live ? (
                <Steps
                  key={`steps-${calls[0]?.id}`}
                  calls={calls}
                  mark={calls === live ? mark : undefined}
                  line={callLine}
                />
              ) : (
                calls.map(callLine)
              ),
            )}
          </ul>
        ),
      )}
      {waiting && !live && (
        <div className="live-line">
          {mark}
          <span className="live-line-text">{t('chat.replying', { name })}</span>
          <LiveTime />
        </div>
      )}
      {shared.length > 0 && (
        <div className="reply-files">
          {shared.map((file, index) => {
            const Card = !madeHere.has(file.id ?? '')
              ? FileCard
              : file.kind === 'image'
                ? MadePicture
                : file.kind === 'video'
                  ? MadeVideo
                  : FileCard;
            return (
              <Card
                // biome-ignore lint/suspicious/noArrayIndexKey: a reply's calls only grow at the end.
                key={index}
                file={file}
                onOpen={() => {
                  const ref = refOf(file);
                  if (ref) openFile?.(ref);
                }}
              />
            );
          })}
        </div>
      )}
      {current && offersComputer(message) && chatAssistant && <ComputerOffer assistantId={chatAssistant} name={name} />}
      {message.status !== 'streaming' && message.sources.length > 0 && <Sources sources={message.sources} />}
      {message.status === 'complete' && message.error && (
        <Notice tone="warning">
          <p>{message.error}</p>
        </Notice>
      )}
      {message.status === 'complete' && onKeepGoing && (
        <div className="row">
          <Button onClick={onKeepGoing} busy={busy}>
            {!busy && <Play size={16} aria-hidden="true" />}
            {t('chat.keepGoing')}
          </Button>
        </div>
      )}
      {message.status === 'stopped' && (
        <p className="message-note">
          <Square size={12} fill="currentColor" aria-hidden="true" />
          {t('chat.stopped')}
        </p>
      )}
      {message.status === 'failed' && (
        <Notice tone="error">
          <p dir={dirOf(why)}>{why}</p>
          {onRetry && (
            <div className="row">
              <Button onClick={onRetry}>
                <RotateCw size={16} aria-hidden="true" />
                {t('chat.tryAgain')}
              </Button>
            </div>
          )}
        </Notice>
      )}
    </>
  );
}

// A link from the web, opened in a new tab, with nothing of this page sent along. That it leaves the app is shown
// by a mark (styles.css).
function WebLink({ title, url }: { title: string; url: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      <bdi>{title}</bdi>
    </a>
  );
}

const siteOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

// Under a reply that asked other assistants: how many made a model call for it, and what the reply took in all, as a
// routine run says it. Nothing when no count or price is known.
export function AskCost({ chatId, message }: { chatId: string; message: ChatMessage }) {
  const { t } = useTranslation();
  const cost = useQuery({
    // A background ask that ends adds its calls.
    queryKey: [
      'reply-cost',
      message.id,
      message.attempt,
      message.status,
      message.tools.map((call) => call.ask?.background?.state ?? '').join(),
    ],
    queryFn: () => api<ReplyCost>('GET', `/api/chats/${chatId}/messages/${message.id}/cost`),
    // Prices that the catalog sets later show on a later visit.
    staleTime: 5 * 60_000,
  });
  const usage = cost.data;
  if (!usage?.asked || (usage.usd === null && usage.input === null && usage.output === null)) return null;
  return (
    <p className="ask-cost">
      <span>{t('chat.askedCount', { count: usage.asked })}</span>
      <RunUsage usage={usage} />
    </p>
  );
}

// A task on one line, as a line's summary shows it.
function shortTask(task: string): string {
  const line = task.replace(/\s+/g, ' ').trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

// What the main assistant asked, folded to three lines when long.
function AskTask({ task, label }: { task: string; label?: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  const long = task.length > 240 || task.split('\n').length > 3;
  return (
    <div className="ask-task">
      <p id={id} className={long && !open ? 'folded' : undefined} dir="auto">
        {task}
      </p>
      {long && (
        <TextToggle label={label ?? t('chat.wholeTask')} expanded={open} controls={id} onClick={() => setOpen(!open)} />
      )}
    </div>
  );
}

// In a group: the member that wrote the reply (`name`) asked another, which answers next.
function MemberAsk({ name, ask }: { name: string; ask: NonNullable<ToolCall['ask']> }) {
  const { t } = useTranslation();
  return (
    <li className="tool-line">
      <span className="tool-line-head">
        <MessagesSquare size={16} aria-hidden="true" />
        <span>
          <Trans
            i18nKey="groups.asked"
            values={{ name, asked: ask.name }}
            components={{ name: <bdi />, asked: <bdi /> }}
          />
        </span>
      </span>
      <AskTask task={ask.question ?? ''} label={t('groups.wholeQuestion')} />
    </li>
  );
}

// The pages the AI's own search cited, under the answer: the first few sites as chips, and all the pages by their
// titles on request.
const SHOWN_SOURCES = 3;
export function Sources({ sources }: { sources: { title: string; url: string }[] }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const id = useId();
  const sites = sources.filter((source, at) => sources.findIndex((s) => siteOf(s.url) === siteOf(source.url)) === at);
  const shown = sites.slice(0, SHOWN_SOURCES);
  const more = sources.length - shown.length;
  return (
    <section className="reply-sources" aria-label={t('chat.sources')}>
      <div className="source-chips">
        {shown.map((source) => (
          <a
            key={source.url}
            className="source-chip"
            href={source.url}
            target="_blank"
            rel="noopener noreferrer"
            title={source.title || source.url}
          >
            <Globe size={14} aria-hidden="true" />
            <bdi className="nav-name">{siteOf(source.url)}</bdi>
          </a>
        ))}
        {more > 0 && (
          <button
            type="button"
            className="source-chip"
            aria-expanded={all}
            aria-controls={id}
            onClick={() => setAll(!all)}
          >
            {all ? t('chat.fewerSources') : t('chat.moreSources', { count: more })}
          </button>
        )}
      </div>
      <ol id={id} hidden={!all}>
        {sources.map((source) => (
          <li key={source.url}>
            <WebLink title={source.title || siteOf(source.url)} url={source.url} />
            <span className="supporting">
              {' '}
              · <bdi>{siteOf(source.url)}</bdi>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

const STARTERS = [
  { key: 'week', Icon: CalendarDays },
  { key: 'reminder', Icon: BellRing },
  { key: 'you', Icon: NotebookPen },
  { key: 'lookUp', Icon: Globe },
] as const;

// How long the saved ideas may take before the general ones show in their place.
const IDEAS_WAIT_MS = 500;

// Ideas for a first message: one puts its beginning in the message box, for the person to finish.
// They step aside once the box holds something, so that one never replaces what the person wrote.
// They are the assistant's own, made from its instructions, with Tell me about you; the general ones show while its own
// are being made, and when it has none.
function Starters({
  assistantId,
  away,
  onChoose,
}: {
  assistantId: string;
  away: boolean;
  onChoose: (text: string) => void;
}) {
  const { t } = useTranslation();
  const own = useQuery({
    queryKey: ['first-ideas', assistantId],
    queryFn: () => api<FirstIdea[]>('GET', `/api/assistants/${assistantId}/first-ideas`),
    // Asked again each time an empty chat opens: the instructions may have changed, or the chat was cleared.
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), IDEAS_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  const general = STARTERS.map(({ key, Icon }) => ({
    key,
    Icon,
    title: t(`chat.hello.${key}.title`),
    hint: t(`chat.hello.${key}.hint`),
    text: t(`chat.hello.${key}.text`),
  }));
  const ideas = own.data?.length
    ? [...own.data.map((idea) => ({ Icon: Lightbulb, ...idea })), ...general.filter(({ key }) => key === 'you')]
    : general;
  const waiting = own.isPending && !waited;
  return (
    <ul className={`starters ${away ? 'away' : ''} ${waiting ? 'waiting' : ''}`} aria-label={t('chat.hello.ideas')}>
      {ideas.map(({ Icon, title, hint, text }, index) => (
        // By place, so that the focus stays when the assistant's own ideas take the place of the general ones.
        // biome-ignore lint/suspicious/noArrayIndexKey: the places are what stays.
        <li key={index}>
          <button type="button" className="starter" onClick={() => onChoose(text)}>
            <span className="starter-icon">
              <Icon size={18} aria-hidden="true" />
            </span>
            <span className="tight">
              <span className="label" dir="auto">
                {title}
              </span>
              <span className="supporting starter-hint" dir="auto">
                {hint}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// In the phone app, what holding a reply opens: the actions under it, with their names.
function HeldReply({ items }: { items: { label: string; icon: ReactNode; onSelect: () => void }[] }) {
  const { t } = useTranslation();
  const [held, setHeld] = useState(false);
  const inside = useRef<HTMLSpanElement>(null);
  const id = useId();
  useHold(inside, () => setHeld(true));
  useEffect(() => {
    if (held) inside.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [held]);
  const choices = [
    ...items,
    {
      label: t('chat.selectText'),
      icon: <TextSelect size={16} aria-hidden="true" />,
      onSelect: () => {
        const message = inside.current?.closest<HTMLElement>('.message');
        if (message) selectText(message);
      },
    },
  ];
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the menu from any item inside it.
    <span
      ref={inside}
      className="held-reply"
      onKeyDown={(event) => {
        if (event.key === 'Escape') setHeld(false);
      }}
    >
      {held && (
        <MenuBox id={id} onClose={() => setHeld(false)}>
          {choices.map(({ label, icon, onSelect }) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => {
                flushSync(() => setHeld(false));
                onSelect();
              }}
            >
              {icon}
              {label}
            </button>
          ))}
        </MenuBox>
      )}
    </span>
  );
}

// Under a reply that has ended: copy it, save it, read it aloud, and when it was written.
// A background ask's end has none: its answer is folded in its line, which has its own links.
function hasActions({ routine }: ChatMessage) {
  return !['answered', 'job', 'asks'].includes(routine?.kind ?? '') && !(routine?.kind === 'video' && routine.failed);
}

function ReplyActions({
  message,
  scope,
  savedId,
  timeZone,
  readAloud,
  voice,
  announce,
  reply,
}: {
  message: ChatMessage;
  // null: the reply cannot be saved, as its assistant was deleted.
  scope: SavedScope | null;
  // undefined until the space's bookmarks are known; null for an unsaved reply.
  savedId: string | null | undefined;
  timeZone?: string;
  // null: replies cannot be read aloud here.
  readAloud: ReadAloud | null;
  // Its writer's voice; null for the default voice.
  voice: VoiceChoice | null;
  announce: (text: string) => void;
  // In a group's chat: the next message answers this reply. `label`: the button's name, with the reply's writer.
  reply?: { label: string; start: () => void } | false;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  if (message.status === 'streaming') return null;
  const zone = message.routine && 'timeZone' in message.routine ? message.routine.timeZone : undefined;
  const when = replyTime(message.createdAt, new Date(), zone ?? timeZone);
  const time = (
    <time className="reply-time" dateTime={message.createdAt} title={when.full}>
      {when.short}
    </time>
  );
  if (message.status === 'failed' || !message.text.trim()) return <div className="reply-actions">{time}</div>;
  const reading = readAloud?.reading?.id === message.id;
  const action = savedId ? t('savedReplies.remove') : t('savedReplies.save');
  const toggle = async () => {
    if (saving || savedId === undefined || !scope) return;
    setSaving(true);
    setSaveError('');
    try {
      if (savedId) await removeSavedReply(client, scope, savedId);
      else await saveReply(client, scope, message);
      announce(savedId ? t('savedReplies.removed') : t('savedReplies.saved'));
      haptic('success');
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setSaveError(savedId ? t('savedReplies.openToRemove') : t('savedReplies.changed'));
      } else setSaveError(savedId ? t('savedReplies.removeFailed') : t('savedReplies.saveFailed'));
    } finally {
      setSaving(false);
    }
  };
  const copy = async () => {
    // With its formatting, from what this page shows of it; the Markdown itself for plain targets.
    const shown = document.querySelector(`.chat-messages > li[data-id="${message.id}"]`);
    const html = shown && replyHtml(shown);
    if (!(await (html ? copyRich(html, message.text) : copyText(message.text)))) return;
    setCopied(true);
    announce(t('chat.copied'));
    haptic('success');
  };
  const speaks = readAloud && speakable(message.text) !== '';
  return (
    <div className="reply-actions">
      <HeldReply
        items={[
          { label: t('chat.copyReply'), icon: <Copy size={16} aria-hidden="true" />, onSelect: () => void copy() },
          ...(speaks
            ? [
                reading
                  ? {
                      label: t('chat.stopReading'),
                      icon: <Square size={16} aria-hidden="true" />,
                      onSelect: readAloud.stop,
                    }
                  : {
                      label: t('chat.readAloud'),
                      icon: <Volume2 size={16} aria-hidden="true" />,
                      onSelect: () => readAloud.start(message, voice),
                    },
              ]
            : []),
          ...(scope && savedId !== undefined
            ? [{ label: action, icon: <Bookmark size={16} aria-hidden="true" />, onSelect: () => void toggle() }]
            : []),
          ...(reply
            ? [
                {
                  label: reply.label,
                  icon: <ReplyIcon size={16} className="flip-rtl" aria-hidden="true" />,
                  onSelect: reply.start,
                },
              ]
            : []),
        ]}
      />
      <button
        type="button"
        className={`icon-button ${copied ? 'on' : ''}`}
        aria-label={copied ? t('chat.copied') : t('chat.copyReply')}
        title={copied ? t('chat.copied') : t('chat.copyReply')}
        onClick={() => void copy()}
      >
        {copied ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
      </button>
      {reply && (
        <button
          type="button"
          className="icon-button"
          aria-label={reply.label}
          title={reply.label}
          onClick={reply.start}
        >
          <ReplyIcon size={18} className="flip-rtl" aria-hidden="true" />
        </button>
      )}
      {scope && (
        <button
          type="button"
          className={`icon-button ${savedId ? 'on' : ''}`}
          aria-label={action}
          title={action}
          aria-pressed={Boolean(savedId)}
          aria-busy={saving || undefined}
          disabled={saving || savedId === undefined}
          onClick={toggle}
        >
          {saving ? (
            <Loader2 className="spinner" size={18} aria-hidden="true" />
          ) : (
            <Bookmark size={18} fill={savedId ? 'currentColor' : 'none'} aria-hidden="true" />
          )}
        </button>
      )}
      {speaks &&
        (reading ? (
          <>
            <button
              type="button"
              className="icon-button on"
              aria-label={t('chat.stopReading')}
              title={t('chat.stopReading')}
              onClick={readAloud.stop}
            >
              <Square size={14} fill="currentColor" aria-hidden="true" />
            </button>
            <span className={`reading-bars ${readAloud.reading?.phase}`} aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </span>
          </>
        ) : (
          <button
            type="button"
            className="icon-button"
            aria-label={t('chat.readAloud')}
            title={t('chat.readAloud')}
            onClick={() => readAloud.start(message, voice)}
          >
            <Volume2 size={18} aria-hidden="true" />
          </button>
        ))}
      {readAloud?.failed === message.id && <span className="reply-actions-error">{t('chat.couldNotRead')}</span>}
      {time}
      {zone && zone !== (timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone) && (
        <bdi className="reply-time">{zone}</bdi>
      )}
      {saveError && (
        <span className="field-error" role="alert">
          {saveError}
        </span>
      )}
    </div>
  );
}

// The files that a reply gave the person, each once, in the order it first gave them: the ones it shared, and the
// ones it wrote or changed (under the name they have after the last of these).
const MAKES = ['generate_image', 'generate_video'];
const GIVES = ['file_share', 'file_write', 'file_edit', 'file_from_computer', ...MAKES];
// Whether a reply that has ended offers to turn the assistant's computer on: its work needed it.
export const offersComputer = (message: ChatMessage) =>
  message.status !== 'streaming' && message.tools.some((call) => call.computerOffer);

export function sharedFiles(message: ChatMessage): MessageFile[] {
  const given = new Map<string, MessageFile>();
  // One that was deleted since has no id: its card stays, as removed.
  for (const call of message.tools)
    if (GIVES.includes(call.name) && call.status === 'done' && call.file) given.set(call.file.id ?? call.id, call.file);
  return [...given.values()];
}

// The files of a reply that it made as pictures or videos: they show large.
export const madeIn = (message: ChatMessage) =>
  new Set(message.tools.flatMap((call) => (MAKES.includes(call.name) && call.file?.id ? [call.file.id] : [])));

// The words of a call about a file ("Read handbook.txt"): the file's name keeps its own direction, so that an Arabic
// name does not turn the line around.
function FileSummary({ call }: { call: ToolCall }) {
  const name = call.file?.name ?? '';
  const line = lineText(call);
  if (!name || !line.endsWith(name)) return <>{line}</>;
  return (
    <>
      {line.slice(0, -name.length)}
      <bdi>{name}</bdi>
    </>
  );
}

// The sign of a call that ended well, by what it did.
const TOOL_ICONS: Record<string, typeof Check> = {
  web_search: Globe,
  web_fetch: Globe,
  google_search: Globe,
  memory_search: Search,
  chat_search: Search,
  remember: BookmarkCheck,
  learned: BookmarkCheck,
  files_find: FolderSearch,
  file_read: FileText,
  file_share: FileText,
  file_write: FilePen,
  file_edit: FilePen,
  file_from_computer: FileText,
  file_to_computer: Monitor,
  computer_look: Eye,
  generate_image: ImageIcon,
  generate_video: Film,
  open_work_add: ListPlus,
  open_work_update: ListChecks,
  vault_ask_key: KeyRound,
  vault_ask_login: KeyRound,
  vault_create: KeyRound,
  vault_list: KeyRound,
  vault_contact: KeyRound,
  // Replies saved before the list had variables and contacts.
  vault_keys: KeyRound,
  vault_request: KeyRound,
  server_run: Server,
  computer_run: SquareTerminal,
  computer_jobs: SquareTerminal,
  screen_look: Eye,
  screen_act: MousePointerClick,
  browser_open: Globe,
  browser_read: ScrollText,
  browser_act: MousePointerClick,
  browser_tabs: PanelsTopLeft,
  computer_needs_you: Monitor,
  computer_offer: Monitor,
  place_offer: MapPin,
  plugin_find: Plug,
  plugin_suggest: Plug,
  computer_read: FileText,
  computer_write: FilePen,
  computer_edit: FilePen,
  computer_list: FolderOpen,
  computer_search: Search,
  ask_assistant: MessagesSquare,
  load_skill: BookOpen,
  server_tools_find: Search,
  server_tool_use: Plug,
};

// The assistant whose chat this is, for the links of its calls (Open work).
export const ChatAssistant = createContext<string | null>(null);
// In the main assistant's chat: starts a message to another assistant, by its name.
// The reply being written: stops waiting for the assistants it asked (Answer now).
export const AnswerNow = createContext<((callId: string) => Promise<void>) | null>(null);
// After this long, a line that waits for another assistant offers Answer now.
const ANSWER_NOW_AFTER_MS = 20_000;
export const ReplyTo = createContext<{ can: (id: string) => boolean; reply: (id: string) => void } | null>(null);

type PagePicture = { url: string; alt: string };

// Where a reply shows the pictures of the pages it read: under the first read of each page. While the reply is written,
// and when it read several pages, they wait to be asked for.
export function pictureGalleries(message: ChatMessage): { shownWith: Set<string>; folded: boolean } {
  const pages = new Set<string>();
  const galleries = new Map<string, string>();
  for (const call of message.tools) {
    const page = call.name === 'web_fetch' && call.status === 'done' ? call.links?.[0]?.url : undefined;
    if (!page) continue;
    pages.add(page);
    if (pagePicturesOf(call).length > 0 && !galleries.has(page)) galleries.set(page, call.id);
  }
  return { shownWith: new Set(galleries.values()), folded: message.status === 'streaming' || pages.size > 1 };
}

// The pictures that Yana's page reader found on a page that a call read: the only pictures that the page loads.
export function pagePicturesOf(call: ToolCall): PagePicture[] {
  return call.name === 'web_fetch' && call.status === 'done' && call.links?.length === 1
    ? (call.links[0]?.pictures ?? [])
    : [];
}

// A picture from the web, loaded from its site with no referrer when it comes near the screen.
// A picture of the assistant's screen that a screen tool took; it opens whole in a new tab.
function ScreenShot({ id }: { id: string }) {
  const { t } = useTranslation();
  const [gone, setGone] = useState(false);
  const url = `/api/screen-pictures/${id}`;
  // Pictures are kept for 30 days: an older one says so.
  if (gone) return <p className="supporting">{t('chat.screenPictureGone')}</p>;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="screen-shot">
      <img
        src={url}
        alt={t('chat.screenPicture')}
        loading="lazy"
        decoding="async"
        width={1280}
        height={800}
        onError={() => setGone(true)}
      />
    </a>
  );
}

function WebPicture({ picture, onError }: { picture: PagePicture; onError: () => void }) {
  return (
    <figure className="web-picture">
      <img
        src={picture.url}
        alt={picture.alt}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={onError}
      />
      <figcaption dir={dirOf(picture.alt)}>
        {picture.alt && (
          <>
            <bdi>{picture.alt}</bdi>
            {' · '}
          </>
        )}
        <bdi>{siteOf(picture.url)}</bdi>
      </figcaption>
    </figure>
  );
}

// The pictures of a page read: the first one large and the rest on request, or all on request when `folded`. One that
// fails to load is left out, and the next takes its place.
function PagePictures({ pictures, folded }: { pictures: PagePicture[]; folded: boolean }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const listId = useId();
  const loadable = pictures.filter((picture) => !failed.has(picture.url));
  const shown = all ? loadable : folded ? [] : loadable.slice(0, 1);
  const hidden = loadable.length - shown.length;
  if (loadable.length === 0) return null;
  return (
    <div id={listId} className="tool-line-pictures">
      {shown.map((picture) => (
        <WebPicture
          key={picture.url}
          picture={picture}
          onError={() => setFailed((before) => new Set(before).add(picture.url))}
        />
      ))}
      {hidden > 0 && (
        <TextToggle
          label={shown.length === 0 ? t('chat.showPictures', { count: hidden }) : t('chat.showMore', { count: hidden })}
          expanded={false}
          controls={listId}
          onClick={() => setAll(true)}
        />
      )}
    </div>
  );
}

// A command's line: the part between backticks as code.
function WithCode({ text }: { text: string }) {
  const start = text.indexOf('`');
  const end = text.lastIndexOf('`');
  if (start === -1 || end <= start) return <>{text}</>;
  return (
    <>
      {text.slice(0, start)}
      <code className="code tool-line-code" dir="ltr">
        {text.slice(start + 1, end)}
      </code>
      {text.slice(end + 1)}
    </>
  );
}

// One tool call of a reply: what it did, in words, with a sign of how it went. A page read links its page and shows
// its pictures (`pictures`: shown, waiting to be asked for, or under another read of the page); a search opens to
// what it found.
const PAGE_TOOLS = new Set(['web_fetch', 'browser_open', 'browser_read', 'browser_act', 'browser_pay', 'browser_tabs']);

export function ToolLine(props: Parameters<typeof CallLine>[0] & { shot?: string; writer?: string }) {
  const chat = useContext(Approvals);
  // A card names the reply's writer: in a group, the member that asks.
  const approvals = chat && { ...chat, name: props.writer ?? chat.name };
  // A call that waits for the person's approval is a card where its line would be.
  const { call } = props;
  if (call.status === 'waiting' && call.approval && approvals) {
    const { keyAsk, loginAsk, codeAsk, cardAsk, docAsk, payAsk, placeAsk, question } = call.approval;
    // A new card for each question of a call, so that one never keeps what was typed in the last.
    if (question)
      return (
        <QuestionCard
          key={call.approval.id}
          call={{ ...call, approval: { ...call.approval, question } }}
          reload={approvals.reload}
        />
      );
    if (call.approval.needsYou)
      return (
        <NeedsYouCard
          call={{ ...call, approval: call.approval }}
          name={approvals.name}
          reload={approvals.reload}
          shot={props.shot}
        />
      );
    if (loginAsk)
      return (
        <LoginAskCard
          key={call.approval.id}
          call={{ ...call, approval: { ...call.approval, loginAsk } }}
          name={approvals.name}
          reload={approvals.reload}
        />
      );
    if (payAsk)
      return (
        <PayAskCard
          key={call.approval.id}
          call={{ ...call, approval: { ...call.approval, payAsk } }}
          name={approvals.name}
          reload={approvals.reload}
        />
      );
    if (cardAsk || docAsk)
      return (
        <CardAskCard
          key={call.approval.id}
          call={{ ...call, approval: call.approval }}
          ask={cardAsk ?? docAsk ?? { host: '', reason: '' }}
          document={!cardAsk}
          name={approvals.name}
          reload={approvals.reload}
        />
      );
    if (codeAsk)
      return (
        <CodeAskCard
          key={call.approval.id}
          call={{ ...call, approval: { ...call.approval, codeAsk } }}
          name={approvals.name}
          reload={approvals.reload}
        />
      );
    if (placeAsk)
      return (
        <PlaceAskCard
          call={{ ...call, approval: { ...call.approval, placeAsk } }}
          name={approvals.name}
          reload={approvals.reload}
        />
      );
    if (keyAsk)
      return (
        <KeyAskCard
          call={{ ...call, approval: { ...call.approval, keyAsk } }}
          name={approvals.name}
          reload={approvals.reload}
        />
      );
    return <ApprovalCard call={{ ...call, approval: call.approval }} {...approvals} />;
  }
  return <CallLine {...props} />;
}

// "Reminder set for tomorrow at 9:00 AM", with the open work it is for. None for a call that kept no time.
function reminderLine(t: TFunction, { at, timeZone, item, changed }: NonNullable<ToolCall['reminder']>) {
  if (!at || !timeZone) return null;
  const when = reminderTime(at, timeZone);
  if (!item) return t('routines.setFor', { when });
  const values = { when, item: isolate(item) };
  return changed ? t('routines.changedForWork', values) : t('routines.setForWork', values);
}

function ReminderAction({ action }: { action: NonNullable<ToolCall['reminder']> }) {
  const { t } = useTranslation();
  const { spaceId } = useParams();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [undone, setUndone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function undo() {
    if (busy || !action.receiptId) return;
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/api/assistants/${action.assistantId}/routines/undo/${action.receiptId}`);
      setUndone(true);
      void client.invalidateQueries({ queryKey: ['routines'] });
      void client.invalidateQueries({ queryKey: ['assistant-counts', action.assistantId] });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="row">
      <Link to={`${assistantTab(spaceId, action.assistantId, 'routines')}#${action.id}`}>
        {t('settings.pages.assistant.routines')}
      </Link>
      {action.receiptId &&
        (undone || action.undone ? (
          <span role="status">{t('routines.undone')}</span>
        ) : (
          <Button variant="tonal" className="small" busy={busy} onClick={undo}>
            {t('routines.undo')}
          </Button>
        ))}
      {error && (
        <span role="alert" className="field-error">
          {error}
        </span>
      )}
    </span>
  );
}

// How long a background job has run, kept up to date.
function JobTime({ since }: { since: string }) {
  const { t } = useTranslation();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(timer);
  }, []);
  const minutes = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
  return (
    <>
      {minutes < 1
        ? t('chat.job.justStarted')
        : minutes < 60
          ? t('chat.job.minutes', { minutes })
          : t('chat.job.hours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 })}
    </>
  );
}

// The sign of how a call went: a muted one for a call that was not allowed.
function CallIcon({ call }: { call: ToolCall }) {
  const refused = wasRefused(call);
  if (call.plugin && call.status === 'done' && !refused) return <OwnPluginIcon plugin={call.plugin} />;
  const running = call.status === 'running' || backgroundOf(call)?.state === 'running';
  const Icon = refused
    ? Ban
    : running
      ? Loader2
      : hasFailed(call)
        ? CircleAlert
        : call.status === 'waiting'
          ? Hand
          : (TOOL_ICONS[call.name] ?? Check);
  return <Icon size={16} className={running ? 'spinner' : undefined} aria-hidden="true" />;
}

// How long the page has shown the step that runs, by the second. Hidden from screen readers, which would read each one.
function LiveTime() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="live-line-time" aria-hidden="true">
      {formatElapsed(seconds)}
    </span>
  );
}

const waitsForAnswer = (call: ToolCall) => call.name === 'ask_assistant' && call.status === 'running';

// A wait for another assistant: after a while, the person can choose not to wait any longer.
function StopWaiting({ call, before }: { call: ToolCall; before?: string }) {
  const { t } = useTranslation();
  const answerNow = useContext(AnswerNow);
  const [waitedLong, setWaitedLong] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setWaitedLong(true), ANSWER_NOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!answerNow || !waitedLong) return null;
  const leave = async () => {
    setLeaving(true);
    setProblem(null);
    try {
      await answerNow(call.id);
    } catch (cause) {
      setLeaving(false);
      setProblem(errorText(cause));
    }
  };
  return (
    <>
      {before}
      <button type="button" className="link-button" disabled={leaving} onClick={() => void leave()}>
        {leaving ? t('chat.answeringNow') : t('chat.answerNow')}
      </button>
      {problem && (
        <span role="alert" className="tool-line-error">
          {' '}
          {problem}
        </span>
      )}
    </>
  );
}

// What the person stopped on this page: the server changes a call's line only when its reply ends.
const stoppedHere = new Set<string>();

// Stops what a call left running in the background, and says so at once.
function StopBackground({ call, label }: { call: ToolCall; label?: string }) {
  const { t } = useTranslation();
  const [stopping, setStopping] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const job = call.computer?.job;
  const background = backgroundOf(call);
  if (!background) return null;
  const { id } = background;
  if (stoppedHere.has(id)) return <span role="status">{t('chat.background.stopped')}</span>;
  const name = job
    ? t('chat.job.stopLabel')
    : call.video
      ? t('chat.video.stopLabel')
      : t('chat.background.stopLabel', { name: call.ask?.name ?? '' });
  async function stop() {
    setStopping(true);
    setProblem(null);
    try {
      await api(
        'POST',
        job
          ? `/api/computer-jobs/${job.id}/stop`
          : `/api/${call.video ? 'videos' : 'background-asks'}/${encodeURIComponent(id)}/stop`,
      );
      stoppedHere.add(id);
    } catch (cause) {
      setProblem(errorText(cause));
    } finally {
      setStopping(false);
    }
  }
  return (
    <>
      <button type="button" className="link-button" disabled={stopping} aria-label={name} onClick={() => void stop()}>
        {stopping ? t('chat.background.stopping') : (label ?? name)}
      </button>
      {problem && (
        <span role="alert" className="tool-line-error">
          {' '}
          {problem}
        </span>
      )}
    </>
  );
}

// Tool calls in a row, on one line that opens to a line for each. While the assistant works on them, its moving `mark`
// starts the line, which says what it does now; afterwards, the plugin when they all used the same one, and what did
// not go well.
function Steps({ calls, mark, line }: { calls: ToolCall[]; mark?: ReactNode; line: (call: ToolCall) => ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  const now = mark ? (calls.findLast((call) => call.status === 'running') ?? calls.at(-1)) : undefined;
  const asked = calls.findLast(waitsForAnswer);
  const inBackground = calls.findLast((call) => backgroundOf(call)?.state === 'running');
  const failed = calls.filter(hasFailed).length;
  const refused = calls.filter(wasRefused).length;
  const first = calls[0]?.plugin;
  const plugin = first && calls.every((call) => call.plugin?.id === first.id) ? first : undefined;
  const wentWrong = (
    <>
      {failed > 0 && `${t('chat.steps.failed', { count: failed })} · `}
      {refused > 0 && `${t('chat.steps.refused', { count: refused })} · `}
    </>
  );
  return (
    <li className={`tool-line ${now ? 'running' : failed ? 'failed' : refused ? 'refused' : 'done'}`}>
      {now ? (
        <button
          type="button"
          className="live-line"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          {mark}
          <span className="live-line-text" dir="auto">
            {now.name.startsWith('computer_') ? <WithCode text={lineText(now)} /> : lineText(now)}
          </span>
          <LiveTime key={now.id} />
          <span className="live-line-count">
            {wentWrong}
            {t('chat.steps.count', { count: calls.length })}
            {open ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
          </span>
        </button>
      ) : (
        <span className="tool-line-head">
          {failed ? (
            <CircleAlert size={16} aria-hidden="true" />
          ) : refused ? (
            <Ban size={16} aria-hidden="true" />
          ) : plugin ? (
            <OwnPluginIcon plugin={plugin} />
          ) : (
            <Check size={16} aria-hidden="true" />
          )}
          <span>
            {plugin && (
              <>
                <Trans i18nKey="chat.steps.used" values={{ name: plugin.name }} components={{ name: <bdi /> }} />
                {' · '}
              </>
            )}
            {wentWrong}
            <TextToggle
              label={t('chat.steps.count', { count: calls.length })}
              expanded={open}
              controls={id}
              onClick={() => setOpen(!open)}
            />
          </span>
        </span>
      )}
      {/* Open or closed, so that the wait counts from its start; the line of the call then has none. */}
      {asked && (
        <span className="live-line-stop">
          <StopWaiting key={asked.id} call={asked} />
        </span>
      )}
      {/* Open, each running job has its own Stop. */}
      {inBackground && !open && (
        <span className="live-line-stop">
          <StopBackground key={inBackground.id} call={inBackground} />
        </span>
      )}
      <ul id={id} hidden={!open} className="tool-lines tool-steps">
        {open && (asked ? <AnswerNow.Provider value={null}>{calls.map(line)}</AnswerNow.Provider> : calls.map(line))}
      </ul>
    </li>
  );
}

function CallLine({
  call,
  pictures: picturesShown = 'open',
}: {
  call: ToolCall;
  pictures?: 'open' | 'folded' | 'none';
}) {
  const { t } = useTranslation();
  const job = call.computer?.job;
  const background = backgroundOf(call);
  const refused = wasRefused(call);
  const command = call.status === 'running' ? undefined : call.computer;
  // A file the assistant wrote or edited on its computer opens to what changed.
  const changed = call.status === 'done' ? call.computerFile : undefined;
  // A screen tool's picture: under the line for a look, behind Screen for actions.
  const shot = call.status === 'done' ? call.screenPicture : undefined;
  const lookShot = call.name === 'screen_look' ? shot : undefined;
  const actShot = call.name === 'screen_look' ? undefined : shot;
  const links = call.links ?? [];
  const openFile = useContext(OpenFile);
  // A change of open work that went through links to the assistant's Open work page.
  const chatAssistant = useContext(ChatAssistant);
  const openWork = call.name.startsWith('open_work_') && call.status === 'done' && chatAssistant !== null;
  // A file read opens its preview, as a page read links its page; a deleted file is only named.
  const readFile = call.name === 'file_read' && call.status === 'done' && call.file?.id ? call.file : undefined;
  // A page read, or a page the assistant opened or read in its computer's browser, links to its page.
  const page = PAGE_TOOLS.has(call.name) && links.length === 1 ? links[0] : undefined;
  const found = !page && links.length > 0;
  const pictures = picturesShown === 'none' ? [] : pagePicturesOf(call);
  // A search whose line shows only the start of its query opens to all of it, also when it found nothing.
  // For a batch, the line only shows the first query.
  const queries = call.queries ?? (call.query && !call.summary.endsWith(call.query) ? [call.query] : []);
  // An answer of another assistant that the main assistant asked opens under the line, with a link to its chat.
  const answer = call.name === 'ask_assistant' && call.status === 'done' ? call.ask?.answer : undefined;
  const { spaceId } = useParams();
  const replyTo = useContext(ReplyTo);
  const more =
    found || queries.length > 0 || Boolean(answer) || Boolean(command) || Boolean(changed) || Boolean(actShot);
  // What the person asked with "@Name" is open until they fold it.
  const [chosen, setOpen] = useState<boolean | null>(null);
  const open = chosen ?? Boolean(answer && call.ask?.direct);
  const listId = useId();
  return (
    <li className={`tool-line ${refused ? 'refused' : call.status}`}>
      {call.computerNote && (
        <span className="tool-line-head">
          <RotateCcw size={16} aria-hidden="true" />
          <span>{t(`chat.computerNote.${call.computerNote}`)}</span>
        </span>
      )}
      <span className="tool-line-head">
        <CallIcon call={call} />
        <span>
          {page ? (
            <WebLink title={lineText(call)} url={page.url} />
          ) : readFile && openFile ? (
            <button
              type="button"
              className="link-button"
              dir="auto"
              onClick={() => {
                const ref = refOf(readFile);
                if (ref) openFile(ref);
              }}
            >
              <FileSummary call={call} />
            </button>
          ) : call.file ? (
            <span dir="auto">
              <FileSummary call={call} />
            </span>
          ) : (
            // A tool's line starts with the app's words and may end with the person's (a title, a query, a reminder):
            // the first letter sets the direction, so Arabic words follow the app's instead of turning the line around.
            <span dir="auto">
              {call.name.startsWith('computer_') ? (
                <WithCode text={lineText(call)} />
              ) : (
                (call.reminder && reminderLine(t, call.reminder)) || lineText(call)
              )}
            </span>
          )}
          {call.reminder && <ReminderAction key={call.reminder.receiptId} action={call.reminder} />}
          {waitsForAnswer(call) && <StopWaiting call={call} before=" · " />}
          {background?.state === 'running' && (
            <>
              {job && (
                <>
                  {' · '}
                  <JobTime since={job.startedAt} />
                </>
              )}
              {' · '}
              <StopBackground call={call} label={t('chat.background.stop')} />
            </>
          )}
          {background?.state === 'stopped' && (
            <>
              {' · '}
              {t('chat.background.stopped')}
            </>
          )}
          {(job ?? call.video) && (background?.state === 'done' || background?.state === 'failed') && (
            <>
              {' · '}
              {t(background.state === 'done' ? 'chat.job.done' : 'chat.job.notDone')}
            </>
          )}
          {call.ask && !call.ask.left && spaceId && (
            <>
              {' · '}
              <Link to={`/s/${spaceId}/a/${call.ask.assistantId}`}>
                <Trans i18nKey="chat.openChatOf" values={{ name: call.ask.name }} components={{ name: <bdi /> }} />
              </Link>
            </>
          )}
          {openWork && (
            <>
              {' · '}
              <Link to={assistantTab(spaceId, chatAssistant, 'open-work')}>{t('openWork.link')}</Link>
            </>
          )}
          {more && (
            <>
              {' · '}
              <TextToggle
                label={
                  actShot
                    ? t('chat.screenToggle')
                    : command || changed
                      ? t('chat.commandDetails')
                      : answer
                        ? t('chat.answer')
                        : found
                          ? t('chat.results', { count: links.length })
                          : queries.length > 1
                            ? t('chat.searches', { count: queries.length })
                            : t('chat.wholeSearch')
                }
                expanded={open}
                controls={listId}
                onClick={() => setOpen(!open)}
              />
            </>
          )}
        </span>
      </span>
      {lookShot && (
        <div className="tool-line-pictures">
          <ScreenShot id={lookShot} />
        </div>
      )}
      {more && (
        <div id={listId} hidden={!open} className="tool-line-more">
          {actShot && open && <ScreenShot id={actShot} />}
          {answer && (
            <div className="ask-answer">
              <Markdown text={answer} />
              {replyTo && call.ask && replyTo.can(call.ask.assistantId) && (
                <p>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => call.ask && replyTo.reply(call.ask.assistantId)}
                  >
                    <Trans i18nKey="chat.replyTo" values={{ name: call.ask.name }} components={{ name: <bdi /> }} />
                  </button>
                </p>
              )}
            </div>
          )}
          {queries.map((query, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the provider's list is fixed and may repeat a query.
            <p key={index} className="tool-line-query" dir={dirOf(query)}>
              {query}
            </p>
          ))}
          {changed?.preview !== undefined && (
            <pre className="tool-line-command" dir="auto">
              {changed.preview}
            </pre>
          )}
          {changed?.old !== undefined && (
            <>
              <p className="tool-line-query supporting">{t('chat.replaced')}</p>
              <pre className="tool-line-command" dir="ltr">
                {changed.old}
              </pre>
              <p className="tool-line-query supporting">{t('chat.replacedWith')}</p>
              <pre className="tool-line-command" dir="ltr">
                {changed.new}
              </pre>
            </>
          )}
          {command && (
            <>
              <pre className="tool-line-command" dir="ltr">
                {command.command}
              </pre>
              <p className="tool-line-query supporting">
                {[
                  command.exitCode !== null && t('chat.exitCode', { code: command.exitCode }),
                  command.ended === 'timedout' && t('chat.commandTimedOut'),
                  command.ended === 'stopped' && t('chat.commandStopped'),
                  command.ended === 'toolarge' && t('chat.commandTooLarge'),
                  command.ended === 'unknown' && t('chat.commandUnknown'),
                  command.ended === 'lost' && t('chat.job.lostWhy'),
                  job && t('chat.job.outputSoFar'),
                  command.exitCode === null && !command.ended && !job && t('chat.commandNotRun'),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {command.output && (
                <pre className="tool-line-command" dir="ltr">
                  {command.output}
                </pre>
              )}
            </>
          )}
          {found && (
            <ol className="tool-line-links">
              {links.map((link) => (
                <li key={link.url}>
                  <WebLink title={link.title || siteOf(link.url)} url={link.url} />
                  <span className="supporting">
                    {' '}
                    · <bdi>{siteOf(link.url)}</bdi>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
      {pictures.length > 0 && <PagePictures pictures={pictures} folded={picturesShown === 'folded'} />}
      {call.pluginView && (
        <Suspense>
          <ToolView id={call.pluginView} plugin={call.plugin} />
        </Suspense>
      )}
    </li>
  );
}
