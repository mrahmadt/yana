import { applyDelta, applyTool, type ChatEvent, type ChatMessage, type ChatView, mergeMessages } from '@app/contracts';

// What a page knows of one chat. Answers and events are merged into it, never put in its place (see `mergeMessages`).
export type ChatState = {
  chatId: string | null;
  messages: ChatMessage[];
  phase: 'loading' | 'ready' | 'failed';
  // Why the chat could not be loaded.
  error: string | null;
  // The page missed something, and loads the chat again.
  stale: boolean;
};

export type ChatAction =
  | { type: 'loaded'; view: ChatView }
  | { type: 'load-failed'; error: string }
  | { type: 'merge'; messages: ChatMessage[] }
  | { type: 'event'; event: ChatEvent }
  | { type: 'reloading' };

export const emptyChat: ChatState = { chatId: null, messages: [], phase: 'loading', error: null, stale: false };

export function reduceChat(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'loaded':
      return {
        chatId: action.view.chatId,
        messages: mergeMessages(state.messages, action.view.messages),
        phase: 'ready',
        error: null,
        stale: false,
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
      const { messages, gap } =
        event.type === 'tool' ? applyTool(state.messages, event) : applyDelta(state.messages, event);
      if (gap) return { ...state, stale: true };
      return messages === state.messages ? state : { ...state, messages };
    }
  }
}
