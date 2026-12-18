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
  messages: ChatMessage[];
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
  messages: [],
  phase: 'loading',
  error: null,
  stale: false,
  hasEarlier: false,
  summary: null,
};

// The messages with `incoming` merged in. The files of a person's message come from the newest copy that has them: a
// message that the server sends again only for its other fields leaves them out, and the page keeps the cards it has.
export function mergeWithFiles(messages: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const merged = mergeMessages(messages, incoming);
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

export function reduceChat(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'loaded': {
      // Earlier messages that the page loaded stay, and so does whether there are more before them.
      const oldest = action.view.messages[0]?.seq ?? Number.POSITIVE_INFINITY;
      const keptEarlier = state.messages.some((message) => message.seq < oldest);
      return {
        chatId: action.view.chatId,
        messages: mergeWithFiles(state.messages, action.view.messages),
        phase: 'ready',
        error: null,
        stale: false,
        hasEarlier: keptEarlier ? state.hasEarlier : action.view.hasEarlier,
        // Only the newest page says what the model sees.
        seesImages: action.view.seesImages ?? state.seesImages,
        imagesElsewhere: action.view.imagesElsewhere ?? state.imagesElsewhere,
        summary: laterSummary(state.summary, action.view.summary),
      };
    }
    case 'earlier':
      if (action.view.chatId !== state.chatId) return state;
      return {
        ...state,
        messages: mergeWithFiles(state.messages, action.view.messages),
        hasEarlier: action.view.hasEarlier,
        summary: laterSummary(state.summary, action.view.summary),
      };
    case 'load-failed':
      // A chat that is on screen stays there when loading it again fails.
      return state.phase === 'ready' ? state : { ...state, phase: 'failed', error: action.error };
    case 'merge':
      return afterFailure(state, { ...state, messages: mergeWithFiles(state.messages, action.messages) });
    case 'reloading':
      return { ...state, stale: false };
    case 'file-removed': {
      const messages = withoutFile(state.messages, action.fileId);
      return messages === state.messages ? state : { ...state, messages };
    }
    case 'event': {
      const { event } = action;
      // The stream carries every chat of the person.
      if (event.type === 'ping' || event.type === 'read' || event.type === 'notices' || event.chatId !== state.chatId)
        return state;
      if (event.type === 'message')
        return afterFailure(state, { ...state, messages: mergeWithFiles(state.messages, [event.message]) });
      if (event.type === 'summary') return { ...state, summary: laterSummary(state.summary, event.summary) };
      const { messages, gap } =
        event.type === 'tool' ? applyTool(state.messages, event) : applyDelta(state.messages, event);
      if (gap) return { ...state, stale: true };
      return messages === state.messages ? state : { ...state, messages };
    }
  }
}
