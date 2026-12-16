import type { AssistantView, ChatMessage } from '@app/contracts';
import { ArrowDown, RotateCw, SendHorizontal, Square } from 'lucide-react';
import { type FormEvent, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Kite } from '../components/kite';
import { Button, Loading, Notice } from '../components/ui';
import { dirOf } from './direction';
import { Markdown } from './markdown';
import { useChat } from './use-chat';

// How near the end of the chat still counts as reading its end, in pixels.
const NEAR_END = 80;

// The chat with an assistant: its messages, and the box that the person writes in.
export function ChatView({ assistant }: { assistant: AssistantView }) {
  const chat = useChat(assistant.id);
  const [draft, setDraft] = useState('');
  const [behind, setBehind] = useState(false);
  const scroller = useRef<HTMLElement>(null);
  const atEnd = useRef(true);
  const box = useRef<HTMLTextAreaElement>(null);

  const newest = chat.messages.at(-1);
  const writing = newest?.status === 'streaming' ? newest : null;
  const canSend = chat.phase === 'ready' && !writing && !chat.busy && draft.trim() !== '';

  // Follows the chat as it grows while the person reads its end, and leaves them where they are otherwise.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the chat grows.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
  }, [chat.messages.length, newest?.text.length, newest?.status]);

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

  // The box grows with what is written in it, up to the height that its style allows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the text changes.
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.blockSize = 'auto';
    element.style.blockSize = `${element.scrollHeight}px`;
  }, [draft]);

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!canSend) return;
    const text = draft.trim();
    atEnd.current = true;
    // The box empties at once, for the next message. A message that was not sent comes back, unless more was written.
    setDraft('');
    box.current?.focus();
    if (!(await chat.send(text))) setDraft((written) => written || text);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  }

  return (
    <div className="chat">
      <div className="chat-body">
        <section
          ref={scroller}
          className="chat-scroll"
          // The chat scrolls by itself, so the keyboard can reach it, and it has a name.
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must be reachable by keyboard.
          tabIndex={0}
          aria-label={`Chat with ${assistant.name}`}
          onScroll={(event) => {
            const element = event.currentTarget;
            atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_END;
            setBehind(!atEnd.current);
          }}
        >
          {chat.phase === 'loading' && <Loading />}
          {chat.phase === 'failed' && <Notice tone="error">{chat.error}</Notice>}
          {chat.phase === 'ready' && chat.messages.length === 0 && (
            <div className="chat-empty">
              <Kite kite={assistant.kite} size="large" />
              <h2>{assistant.name}</h2>
              {assistant.about && <p className="supporting">{assistant.about}</p>}
            </div>
          )}
          {chat.messages.length > 0 && (
            <ol className="chat-messages">
              {chat.messages.map((message) => (
                <li key={message.id} className={`message ${message.role}`}>
                  {message.role === 'user' ? (
                    <div className="bubble">
                      <p dir={dirOf(message.text)}>{message.text}</p>
                    </div>
                  ) : (
                    <Reply
                      message={message}
                      name={assistant.name}
                      onRetry={message === newest && !chat.busy ? () => void chat.retry(message) : undefined}
                    />
                  )}
                </li>
              ))}
            </ol>
          )}
        </section>
        {behind && (
          <button
            type="button"
            className="icon-button jump-latest"
            aria-label="Jump to latest"
            title="Jump to latest"
            onClick={() => {
              const element = scroller.current;
              if (!element) return;
              atEnd.current = true;
              element.scrollTop = element.scrollHeight;
              setBehind(false);
            }}
          >
            <ArrowDown size={18} aria-hidden="true" />
          </button>
        )}
      </div>
      {/* Always there, so that a screen reader hears the words when they come. */}
      <p role="status" className="visually-hidden">
        {writing ? `${assistant.name} is replying` : ''}
      </p>
      {chat.problem && (
        <p className="field-error composer-problem" role="alert">
          {chat.problem}
        </p>
      )}
      <form className="composer" onSubmit={submit}>
        <textarea
          ref={box}
          rows={1}
          aria-label={`Message ${assistant.name}`}
          placeholder={`Message ${assistant.name}…`}
          enterKeyHint="send"
          // As the bubble will show it: by the script that most of its words are in.
          dir={dirOf(draft)}
          value={draft}
          disabled={chat.phase !== 'ready'}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {writing ? (
          <Button aria-label="Stop" title="Stop" busy={chat.busy} onClick={() => void chat.stop(writing)}>
            {!chat.busy && <Square size={14} fill="currentColor" aria-hidden="true" />}
          </Button>
        ) : (
          <Button type="submit" variant="primary" aria-label="Send" title="Send" busy={chat.busy} disabled={!canSend}>
            {!chat.busy && <SendHorizontal size={16} aria-hidden="true" />}
          </Button>
        )}
      </form>
    </div>
  );
}

// What the assistant wrote, and how it ended. `onRetry`: this reply can be tried again now.
function Reply({ message, name, onRetry }: { message: ChatMessage; name: string; onRetry?: () => void }) {
  return (
    <>
      {message.text !== '' && <Markdown text={message.text} />}
      {message.status === 'streaming' && message.text === '' && (
        <span className="typing" role="img" aria-label={`${name} is replying`}>
          <span />
          <span />
          <span />
        </span>
      )}
      {message.status === 'stopped' && (
        <p className="message-note">
          <Square size={12} fill="currentColor" aria-hidden="true" />
          Stopped
        </p>
      )}
      {message.status === 'failed' && (
        <Notice tone="error">
          <p>{message.error ?? 'This reply failed.'}</p>
          {onRetry && (
            <div className="row">
              <Button onClick={onRetry}>
                <RotateCw size={16} aria-hidden="true" />
                Try again
              </Button>
            </div>
          )}
        </Notice>
      )}
    </>
  );
}
