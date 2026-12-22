import type { AssistantView, ChatMatches } from '@app/contracts';
import { ChevronLeft, ChevronRight, List, Search, UserRound } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { AssistantMark } from '../components/kite';
import { Button, Notice } from '../components/ui';
import { formatDate, formatNumber } from '../i18n/format';
import { messageMatch } from './commands';

type Results = { query: string; data: ChatMatches };

// The server counts matching messages, not occurrences, and only tells us whether another page exists.
function useMatchCount({ matches, hasEarlier }: ChatMatches) {
  const { t } = useTranslation();
  const amount = formatNumber(matches.length);
  return hasEarlier ? t('chat.commands.partialCount', { amount }) : amount;
}

export function ChatSearchTitle({ query, data }: Results) {
  const { t } = useTranslation();
  const amount = useMatchCount(data);
  return (
    <span className="chat-search-title">
      <Search className="chat-search-icon" size={20} aria-hidden="true" />
      <span className="visually-hidden">{t('chat.commands.find', { query })}</span>
      <bdi aria-hidden="true" title={query}>
        {query}
      </bdi>
      <span className="supporting" dir="auto">
        {t('chat.commands.matches', { count: data.matches.length, amount })}
      </span>
    </span>
  );
}

// Keep both views inert: a search hit in an old message must never load pictures or run its markup.
function MatchText({ parts, excerpt = false }: { parts: ReturnType<typeof messageMatch>; excerpt?: boolean }) {
  const { before, hit, after } = parts;
  // At most one preceding line, so a list of short items cannot push the hit out of its preview.
  const start = excerpt ? before.slice(-32).trimStart().split(/\n+/).slice(-2).join('\n') : before;
  const end = excerpt ? (after.split('\n', 1)[0] ?? '') : after;
  return (
    <span className="match-text" dir="auto">
      {excerpt && before.length > 32 && '…'}
      {start}
      {hit && <mark>{hit}</mark>}
      {excerpt ? end.slice(0, 52) : end}
      {excerpt && end.length > 52 && '…'}
    </span>
  );
}

export function ChatSearch({
  assistant,
  chatId,
  query,
  data,
  timeZone,
  load,
  onShow,
  onChange,
}: Results & {
  assistant: AssistantView;
  chatId: string;
  timeZone?: string;
  // Loads the chat back to a message; `onShow` then goes to it.
  load: (seq: number, wanted: () => boolean) => Promise<void>;
  onShow: (seq: number) => void;
  onChange: (page: ChatMatches) => void;
}) {
  const { t } = useTranslation();
  const amount = useMatchCount(data);
  const [index, setIndex] = useState(0);
  const [listing, setListing] = useState(false);
  const [loading, setLoading] = useState<'list' | 'reader' | 'show' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const row = useRef<HTMLButtonElement>(null);
  const reader = useRef<HTMLElement>(null);
  const pageFocus = useRef<{ trigger: HTMLButtonElement; anchor: HTMLElement; firstNew?: number } | null>(null);
  const matches = useMemo(() => {
    const day = (when: string | Date) => formatDate(when, { dateStyle: 'medium', timeZone });
    const today = day(new Date());
    const yesterday = day(new Date(Date.now() - 86_400_000));
    return data.matches.map((message) => {
      const date = day(message.createdAt);
      const time = formatDate(message.createdAt, { timeStyle: 'short', timeZone });
      return {
        ...message,
        name: message.role === 'user' ? t('chat.commands.you') : assistant.name,
        when: t('chat.dateAndTime', {
          date: date === today ? t('chat.commands.today') : date === yesterday ? t('chat.commands.yesterday') : date,
          time,
        }),
        parts: messageMatch(message, query),
      };
    });
  }, [data.matches, query, timeZone, assistant.name, t]);
  const selected = matches[index];
  const last = index === matches.length - 1;

  // On narrow screens only one pane is visible. Move focus with the person, without resetting their place.
  useLayoutEffect(() => {
    if (listing) row.current?.focus();
    else reader.current?.focus({ preventScroll: true });
  }, [listing]);

  // Appending older results must not move the list back to the selected row.
  useLayoutEffect(() => {
    if (selected?.seq === undefined) return;
    if (reader.current) reader.current.scrollTop = 0;
    // The native dialog opens after layout. Wait for its first visible frame before measuring a deep match.
    const frame = requestAnimationFrame(() => {
      row.current?.scrollIntoView({ block: 'nearest' });
      const pane = reader.current;
      const hit = pane?.querySelector('mark');
      if (pane && hit && hit.getBoundingClientRect().bottom > pane.getBoundingClientRect().bottom) {
        hit.scrollIntoView({ block: 'center' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [selected?.seq]);

  function step(to: number) {
    // The arrow at the end of the results becomes disabled and cannot keep focus.
    if (to === 0 || (to === matches.length - 1 && !data.hasEarlier)) reader.current?.focus({ preventScroll: true });
    setIndex(to);
  }

  useLayoutEffect(() => {
    if (loading || !pageFocus.current) return;
    const { trigger, anchor, firstNew } = pageFocus.current;
    pageFocus.current = null;
    // Don't take focus back if the person moved on while waiting. On failure the trigger is ready to retry.
    if (document.activeElement !== anchor) return;
    const added = firstNew === undefined ? null : list.current?.children[firstNew]?.querySelector('button');
    if (added) added.focus();
    else if (!trigger.disabled) trigger.focus();
  }, [loading]);

  async function earlier(from: 'list' | 'reader', trigger: HTMLButtonElement) {
    if (loading || !data.hasEarlier) return;
    // Keep focus in the active pane while the button is busy, even if this is the last page.
    const anchor = from === 'list' ? list.current?.lastElementChild?.querySelector('button') : reader.current;
    if (anchor && document.activeElement === trigger) {
      pageFocus.current = { trigger, anchor, firstNew: from === 'list' ? matches.length : undefined };
      anchor.focus({ preventScroll: true });
    }
    setLoading(from);
    setError(null);
    try {
      const next = await api<ChatMatches>('POST', `/api/chats/${chatId}/find`, {
        text: query,
        before: data.matches.at(-1)?.seq,
      });
      onChange({ matches: [...data.matches, ...next.matches], hasEarlier: next.hasEarlier });
      if (from === 'reader' && next.matches.length) {
        setIndex((current) => (current === index ? current + 1 : current));
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoading(null);
    }
  }

  // Closing the search while the chat loads leaves the person where they are.
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  async function show(seq: number) {
    setLoading('show');
    setError(null);
    try {
      await load(seq, () => open.current);
      if (open.current) onShow(seq);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoading(null);
    }
  }

  if (!selected) return <p className="search-empty">{t('chat.commands.noMatches')}</p>;
  return (
    <>
      {error && <Notice tone="error">{error}</Notice>}
      <div className={`search-panes${listing ? ' listing' : ''}`}>
        <div className="search-results">
          <ol ref={list} className="list-plain" aria-label={t('chat.commands.results')}>
            {matches.map((message, i) => (
              <li key={message.seq}>
                <button
                  type="button"
                  className="search-result"
                  ref={i === index ? row : null}
                  aria-current={i === index || undefined}
                  disabled={loading === 'show'}
                  onClick={() => {
                    setIndex(i);
                    setListing(false);
                  }}
                >
                  <span className="grow">
                    <span className="row spread label">
                      <bdi>{message.name}</bdi>
                      <time dateTime={message.createdAt}>{message.when}</time>
                    </span>
                    <MatchText parts={message.parts} excerpt />
                  </span>
                  <ChevronRight className="chat-search-icon flip-rtl" size={16} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ol>
          {data.hasEarlier && (
            <Button
              className="full"
              busy={loading === 'list'}
              disabled={!!loading}
              onClick={(event) => void earlier('list', event.currentTarget)}
            >
              {t('chat.commands.earlier')}
            </Button>
          )}
        </div>
        <div className="search-reader">
          <section
            className="search-message"
            ref={reader}
            aria-label={t('chat.commands.messageFrom', { name: selected.name, when: selected.when })}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: the full message scrolls independently of the results.
            tabIndex={0}
          >
            <div className="search-author">
              {selected.role === 'assistant' ? (
                <AssistantMark assistant={assistant} size="small" />
              ) : (
                <span className="search-person">
                  <UserRound size={18} aria-hidden="true" />
                </span>
              )}
              <div className="grow">
                <bdi>{selected.name}</bdi>
                <time className="supporting" dateTime={selected.createdAt}>
                  {selected.when}
                </time>
              </div>
            </div>
            <MatchText parts={selected.parts} />
          </section>
          <div className="search-controls">
            <Button variant="tonal" className="show-results" onClick={() => setListing(true)}>
              <List size={18} aria-hidden="true" />
              {t('chat.commands.results')}
            </Button>
            <span className="supporting" role="status" dir="auto">
              {t('chat.commands.position', { current: formatNumber(index + 1), amount })}
            </span>
            <Button
              variant="tonal"
              aria-label={t('chat.commands.newer')}
              title={t('chat.commands.newer')}
              disabled={index === 0 || loading === 'show'}
              onClick={() => step(index - 1)}
            >
              <ChevronLeft size={20} className="flip-rtl" aria-hidden="true" />
            </Button>
            <Button
              variant="tonal"
              aria-label={t('chat.commands.older')}
              title={t('chat.commands.older')}
              disabled={loading === 'show' || (last && (!data.hasEarlier || !!loading))}
              busy={loading === 'reader'}
              onClick={(event) => (last ? void earlier('reader', event.currentTarget) : step(index + 1))}
            >
              {loading !== 'reader' && <ChevronRight size={20} className="flip-rtl" aria-hidden="true" />}
            </Button>
            <Button busy={loading === 'show'} disabled={!!loading} onClick={() => void show(selected.seq)}>
              {t('chat.commands.showInChat')}
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}
