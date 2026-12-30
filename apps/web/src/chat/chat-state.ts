import {
  applyDelta,
  applyTool,
  type ChatEvent,
  type ChatMessage,
  type ChatView,
  laterSummary,
  type MessageFile,
  mergeMessages,
  type SummaryMark,
  type ToolCall,
} from '@app/contracts';

// What a page knows of one chat. Answers and events are merged into it, never put in its place (see `mergeMessages`).
export type ChatState = {
  chatId: string | null;
  deletedThrough: number;
  messages: ChatMessage[];
  // A still-running reply loaded separately from history, until its own page arrives.
  outsidePage?: string;
  phase: 'loading' | 'ready' | 'failed';
  // Why the chat could not be loaded.
  error: string | null;
  // The page missed something, and loads the chat again.
  stale: boolean;
  // Whether the chat has messages older than those the page has.
  hasEarlier: boolean;
  // Where the chat's newest summary ends, the newest the page has heard of.
  summary: SummaryMark | null;
  // Whether the chat's model sees pictures, and whether another model of the server does; unknown until loaded.
  seesImages?: boolean;
  imagesElsewhere?: boolean;
};

export type ChatAction =
  | { type: 'loaded'; view: ChatView }
  | { type: 'earlier'; view: ChatView }
  | { type: 'load-failed'; error: string }
  | { type: 'merge'; messages: ChatMessage[] }
  | { type: 'event'; event: ChatEvent }
  | { type: 'reloading' }
  // A file was deleted: every card of it in the loaded messages shows it removed.
  | { type: 'file-removed'; fileId: string };

export const emptyChat: ChatState = {
  chatId: null,
  deletedThrough: 0,
  messages: [],
  phase: 'loading',
  error: null,
  stale: false,
  hasEarlier: false,
  summary: null,
};

// Whether a reply being written is at its assistant's computer: its newest call is one of the computer's, also while the
// model thinks about the next one. Not while that call waits for the person.
export function usesComputer(messages: ChatMessage[]): boolean {
  return messages.some(({ status, tools }) => {
    const call = tools.at(-1);
    return (
      status === 'streaming' &&
      call !== undefined &&
      call.status !== 'waiting' &&
      /^(computer|screen|browser)_(?!offer$)/.test(call.name)
    );
  });
}

// The messages with `incoming` merged in. The files of a person's message come from the newest copy that has them: a
// message that the server sends again only for its other fields leaves them out, and the page keeps the cards it has.
export function mergeWithFiles(messages: ChatMessage[], incoming: ChatMessage[], outsidePage?: string): ChatMessage[] {
  const merged = withAboutYouDecisions(mergeMessages(messages, incoming), [...messages, ...incoming]);
  // Keep the active controls in reach and the first row available for loading earlier history.
  const first = merged[0];
  if (first && first.id === outsidePage) {
    merged.shift();
    const question = merged.findIndex((row) => row.role === 'user');
    merged.splice(question < 0 ? merged.length : question, 0, first);
  }
  const sent = new Map(incoming.filter((message) => message.files).map((message) => [message.id, message.files]));
  const had = new Map(messages.filter((message) => message.files).map((message) => [message.id, message.files]));
  // The files of calls known to be removed, from the page and from what arrives: by message, try, call and file name.
  // A removal that arrives wins over an id the page has; one the page has is kept against a late copy of the same
  // try. A new try starts afresh, even when it reuses a call's id.
  const removed = new Set([...messages, ...incoming].flatMap(removedCallsOf));
  if (sent.size === 0 && had.size === 0 && removed.size === 0) return merged;
  return merged.map((message) => {
    let next = message;
    const files = stayRemoved(had.get(message.id), sent.get(message.id) ?? had.get(message.id));
    if (files && message.files !== files) next = { ...next, files };
    const isRemoved = (call: ToolCall) =>
      call.file?.id != null && removed.has(callKey(message, call.id, call.file.name));
    if (removed.size > 0 && message.tools.some(isRemoved))
      next = {
        ...next,
        tools: message.tools.map((call) =>
          call.file && isRemoved(call) ? { ...call, file: { ...call.file, id: null } } : call,
        ),
      };
    return next;
  });
}

// The decisions of About you cards, by the suggestion's id, from every copy the page has heard of: an answer reaches its
// card even when the copy kept is the one from before it, and a later copy without the decision never clears it.
function withAboutYouDecisions(merged: ChatMessage[], copies: ChatMessage[]): ChatMessage[] {
  const decided = new Map(
    copies.flatMap((message) =>
      message.tools.flatMap((call) => (call.aboutYou?.decision ? [[call.aboutYou.id, call.aboutYou.decision]] : [])),
    ) as [string, NonNullable<NonNullable<ToolCall['aboutYou']>['decision']>][],
  );
  if (decided.size === 0) return merged;
  const missing = (call: ToolCall) => call.aboutYou && !call.aboutYou.decision && decided.has(call.aboutYou.id);
  return merged.map((message) =>
    message.tools.some(missing)
      ? {
          ...message,
          tools: message.tools.map((call) =>
            call.aboutYou && missing(call)
              ? { ...call, aboutYou: { ...call.aboutYou, decision: decided.get(call.aboutYou.id) } }
              : call,
          ),
        }
      : message,
  );
}

const callKey = (message: ChatMessage, callId: string, name: string) =>
  JSON.stringify([message.id, message.attempt, callId, name]);

function removedCallsOf(message: ChatMessage): string[] {
  return message.tools.flatMap((call) =>
    call.file && call.file.id === null ? [callKey(message, call.id, call.file.name)] : [],
  );
}

// A file removed from a message stays removed: a copy of the message that left before the delete (a late event or
// answer) never brings its card back.
function stayRemoved(had: MessageFile[] | undefined, next: MessageFile[] | undefined): MessageFile[] | undefined {
  if (!had || !next || had === next) return next;
  let changed = false;
  const files = next.map((file, index) => {
    const before = had[index];
    if (before?.id !== null || file.id === null || before.name !== file.name) return file;
    changed = true;
    return { ...file, id: null };
  });
  return changed ? files : next;
}

// The cards of the replies as a loaded page has them: a file that was changed or restored since says so there, while a
// reply that has ended is otherwise kept as the chat had it.
function withFilesNow(messages: ChatMessage[], loaded: ChatMessage[]): ChatMessage[] {
  const byId = new Map(loaded.map((message) => [message.id, message]));
  return messages.map((message) => {
    const from = byId.get(message.id);
    if (!from || from === message || from.attempt !== message.attempt) return message;
    let changed = false;
    const tools = message.tools.map((call) => {
      const file = from.tools.find((each) => each.id === call.id)?.file;
      if (!file?.id || file.id !== call.file?.id) return call;
      if (file.version === call.file.version && file.was === call.file.was) return call;
      changed = true;
      return { ...call, file };
    });
    return changed ? { ...message, tools } : message;
  });
}

// The messages with every card of a file, on a person's message or a call of a reply, marked removed.
export function withoutFile(messages: ChatMessage[], fileId: string): ChatMessage[] {
  let changed = false;
  const next = messages.map((message) => {
    const files = message.files?.some((file) => file.id === fileId);
    const tools = message.tools.some((call) => call.file?.id === fileId);
    if (!files && !tools) return message;
    changed = true;
    return {
      ...message,
      files: files ? message.files?.map((file) => (file.id === fileId ? { ...file, id: null } : file)) : message.files,
      tools: tools
        ? message.tools.map((call) => (call.file?.id === fileId ? { ...call, file: { ...call.file, id: null } } : call))
        : message.tools,
    };
  });
  return changed ? next : messages;
}

// A reply that has just failed, as when its model turned out not to see pictures: the chat is read again, so that what
// the page knows of the model (`seesImages`) is the server's now.
function afterFailure(before: ChatState, after: ChatState): ChatState {
  const was = new Map(before.messages.map((message) => [message.id, message]));
  const failed = after.messages.some((message) => {
    if (message.role !== 'assistant' || message.status !== 'failed') return false;
    const earlier = was.get(message.id);
    return earlier?.status !== 'failed' || earlier.attempt !== message.attempt;
  });
  return failed ? { ...after, stale: true } : after;
}

// A reset can arrive as an event, a command response or on reconnect. A summary covering even one old
// message is invalid, including when its last message was kept.
function afterReset(state: ChatState, deletedThrough: number, keep?: number): ChatState {
  if (deletedThrough <= state.deletedThrough) return state;
  const messages = state.messages.filter((message) => message.seq > deletedThrough);
  return {
    ...state,
    messages,
    deletedThrough,
    summary: null,
    // On reconnect we have no count. If the cut is before all loaded pages, preserve their pagination.
    hasEarlier:
      keep === undefined ? state.hasEarlier && messages.length === state.messages.length : messages.length < keep,
  };
}

export function reduceChat(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'loaded':
    case 'earlier': {
      if (action.type === 'earlier' && action.view.chatId !== state.chatId) return state;
      const through = action.view.deletedThrough ?? 0;
      if (through < state.deletedThrough) return state;
      const current = afterReset(state, through);
      // Earlier messages that the page loaded stay, and so does whether there are more before them.
      const oldest = action.view.messages[0]?.seq ?? Number.POSITIVE_INFINITY;
      const known = current.messages.filter((message) => message.id !== current.outsidePage);
      // Unless more came while the page was away than the newest page holds: those between would be missing without a
      // sign, so the chat starts again from that page.
      const missed =
        action.type === 'loaded' && action.view.hasEarlier && !known.some((message) => message.seq >= oldest);
      const keptEarlier = action.type === 'loaded' && !missed && known.some((message) => message.seq < oldest);
      const extra = action.view.activeReply;
      const previous = missed
        ? []
        : action.type === 'loaded' && current.outsidePage && current.outsidePage !== extra?.id
          ? known
          : current.messages;
      // A reconnect can report an extra reply that this tab has already paged back to. Keep that
      // reply in its usual position once its page has arrived.
      let outsidePage = action.type === 'loaded' ? extra?.id : current.outsidePage;
      if (outsidePage && action.view.messages.some((message) => message.id === outsidePage)) outsidePage = undefined;
      if (outsidePage && outsidePage !== current.outsidePage && previous.some((message) => message.id === outsidePage))
        outsidePage = undefined;
      return {
        ...current,
        chatId: action.view.chatId,
        messages: withFilesNow(
          mergeWithFiles(previous, extra ? [...action.view.messages, extra] : action.view.messages, outsidePage),
          action.view.messages,
        ),
        outsidePage,
        phase: 'ready',
        error: null,
        stale: action.type === 'earlier' && state.stale,
        hasEarlier: keptEarlier ? current.hasEarlier : action.view.hasEarlier,
        // Only the newest page says what the model sees.
        seesImages: action.view.seesImages ?? current.seesImages,
        imagesElsewhere: action.view.imagesElsewhere ?? current.imagesElsewhere,
        summary: laterSummary(current.summary, action.view.summary),
      };
    }
    case 'load-failed':
      // A chat that is on screen stays there when loading it again fails.
      return state.phase === 'ready' ? state : { ...state, phase: 'failed', error: action.error };
    case 'merge': {
      // A snooze change of a reminder, or an answered About you card, of a reply that this page has not loaded stays out:
      // adding it would move the history cursor.
      const loaded = new Set(state.messages.map((message) => message.id));
      const incoming = action.messages.filter(
        (message) =>
          message.seq > state.deletedThrough &&
          !(
            !loaded.has(message.id) &&
            ((message.routine?.kind === 'reminder' && (message.routine.revision ?? 0) > 0) ||
              message.tools.some((call) => call.aboutYou?.decision))
          ),
      );
      return afterFailure(state, { ...state, messages: mergeWithFiles(state.messages, incoming, state.outsidePage) });
    }
    case 'reloading':
      return { ...state, stale: false };
    case 'file-removed': {
      const messages = withoutFile(state.messages, action.fileId);
      return messages === state.messages ? state : { ...state, messages };
    }
    case 'event': {
      const { event } = action;
      // The stream carries every chat of the person.
      if (
        event.type === 'ping' ||
        event.type === 'read' ||
        event.type === 'notices' ||
        event.type === 'computer' ||
        event.type === 'location' ||
        event.type === 'places' ||
        event.type === 'groups' ||
        event.type === 'group-files' ||
        event.chatId !== state.chatId
      )
        return state;
      if (event.type === 'reset') return afterReset(state, event.deletedThrough, event.keep);
      if (event.type === 'message' || event.type === 'group-message')
        return reduceChat(state, { type: 'merge', messages: [event.message] });
      if (event.type === 'summary') {
        if ((event.deletedThrough ?? 0) < state.deletedThrough) return state;
        return { ...state, summary: laterSummary(state.summary, event.summary) };
      }
      const { messages, gap } =
        event.type === 'tool' ? applyTool(state.messages, event) : applyDelta(state.messages, event);
      if (gap) return { ...state, stale: true };
      return messages === state.messages ? state : { ...state, messages };
    }
  }
}
