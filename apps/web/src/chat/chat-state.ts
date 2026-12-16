import {
  applyDelta,
  applyTool,
  type ChatEvent,
  type ChatMessage,
  type ChatView,
  laterSummary,
  mergeMessages,
  type SummaryMark,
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
};

export type ChatAction =
  | { type: 'loaded'; view: ChatView }
  | { type: 'earlier'; view: ChatView }
  | { type: 'load-failed'; error: string }
  | { type: 'merge'; messages: ChatMessage[] }
  | { type: 'event'; event: ChatEvent }
  | { type: 'reloading' };

export const emptyChat: ChatState = {
  chatId: null,
  messages: [],
  phase: 'loading',
  error: null,
  stale: false,
  hasEarlier: false,
  summary: null,
};

export function reduceChat(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'loaded': {
      // Earlier messages that the page loaded stay, and so does whether there are more before them.
      const oldest = action.view.messages[0]?.seq ?? Number.POSITIVE_INFINITY;
      const keptEarlier = state.messages.some((message) => message.seq < oldest);
      return {
        chatId: action.view.chatId,
        messages: mergeMessages(state.messages, action.view.messages),
        phase: 'ready',
        error: null,
        stale: false,
        hasEarlier: keptEarlier ? state.hasEarlier : action.view.hasEarlier,
        summary: laterSummary(state.summary, action.view.summary),
      };
    }
    case 'earlier':
      if (action.view.chatId !== state.chatId) return state;
      return {
        ...state,
        messages: mergeMessages(state.messages, action.view.messages),
        hasEarlier: action.view.hasEarlier,
        summary: laterSummary(state.summary, action.view.summary),
      };
    case 'load-failed':
      // A chat that is on screen stays there when loading it again fails.
      return state.phase === 'ready' ? state : { ...state, phase: 'failed', error: action.error };
    case 'merge':
      return { ...state, messages: mergeMessages(state.messages, action.messages) };
    case 'reloading':
      return { ...state, stale: false };
    case 'event': {
      const { event } = action;
      // The stream carries every chat of the person.
      if (event.type === 'ping' || event.type === 'read' || event.chatId !== state.chatId) return state;
      if (event.type === 'message') return { ...state, messages: mergeMessages(state.messages, [event.message]) };
      if (event.type === 'summary') return { ...state, summary: laterSummary(state.summary, event.summary) };
      const { messages, gap } =
        event.type === 'tool' ? applyTool(state.messages, event) : applyDelta(state.messages, event);
      if (gap) return { ...state, stale: true };
      return messages === state.messages ? state : { ...state, messages };
    }
  }
}
