import type { SavedReply, SpaceView } from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Bookmark, BookmarkMinus, ChevronRight, Search, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router';
import { ApiError } from '../api';
import { Sources } from '../chat/chat-view';
import { dirOf } from '../chat/direction';
import { Markdown } from '../chat/markdown';
import { Kite } from '../components/kite';
import { Loading } from '../components/loading';
import { ConfirmDialog } from '../components/overlay';
import { PageHead } from '../components/page-head';
import { LoadProblem } from '../components/page-state';
import { Button, Field, Notice } from '../components/ui';
import { formatDate } from '../i18n/format';
import { useAssistants } from './data';
import {
  matchingReplies,
  removeSavedReply,
  replyBody,
  replyExcerpt,
  type SavedScope,
  useSavedReplies,
} from './saved-replies';
import { FirstSpace, type ShellContext } from './shell';

export function SavedRepliesPage() {
  const { space } = useOutletContext<ShellContext>();
  return space ? <SavedReplies key={space.id} space={space} /> : <FirstSpace />;
}

// One list for both entry points. Only IDs go in the address; the search stays here while a reply is open.
function SavedReplies({ space }: { space: SpaceView }) {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const assistantId = params.get('assistant');
  const replyId = params.get('reply');
  const [search, setSearch] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const assistants = useAssistants(space.id);
  const scope = { userId: me.user.id, spaceId: space.id };
  const copies = useSavedReplies(scope);
  const base = `/s/${space.id}/saved-replies`;
  const list = assistantId ? `${base}?assistant=${encodeURIComponent(assistantId)}` : base;
  const replies = copies.data;
  if (copies.isPending) return <Loading shape="rows" label={t('savedReplies.loading')} page />;
  if (!replies)
    return (
      <LoadProblem
        error={copies.error}
        title={t('savedReplies.loadFailed')}
        whole
        busy={copies.isFetching}
        onRetry={() => void copies.refetch()}
      />
    );

  if (replyId) {
    const reply = replies.find((item) => item.id === replyId);
    // Return to the existing list entry, or open the list directly for a bookmarked reader URL.
    const back = () => {
      if (location.state?.fromSavedList === list) navigate(-1);
      else navigate(list, { replace: true });
    };
    return (
      <div className="saved-page" key={replyId}>
        <header className="page-head saved-reader-head">
          <button
            type="button"
            className="icon-button"
            onClick={back}
            aria-label={t('savedReplies.back')}
            title={t('savedReplies.back')}
          >
            <ArrowLeft size={18} className="flip-rtl" aria-hidden="true" />
          </button>
          <span>{t('savedReplies.title')}</span>
        </header>
        {reply ? (
          <Reader reply={reply} scope={scope} onRemoved={back} />
        ) : (
          <p className="saved-content">{t('savedReplies.missing')}</p>
        )}
      </div>
    );
  }

  const author =
    assistantId &&
    (assistants.data?.find((item) => item.id === assistantId)?.name ??
      replies.find((reply) => reply.assistantId === assistantId)?.assistantName ??
      t('savedReplies.unknownAssistant'));
  const shown = matchingReplies(replies, assistantId, search);
  const empty = !replies.some((reply) => !assistantId || reply.assistantId === assistantId);
  return (
    <div className="saved-page">
      <div className="saved-content stack-24">
        <PageHead title={t('savedReplies.title')} />
        {replies.length > 0 && (
          <Field label={t('savedReplies.search')}>
            {(props) => (
              <div className="saved-search">
                <Search className="saved-search-icon" size={18} aria-hidden="true" />
                <input
                  {...props}
                  type="search"
                  ref={input}
                  className="input"
                  placeholder={t('savedReplies.searchHint')}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
                {search && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('savedReplies.clearSearch')}
                    title={t('savedReplies.clearSearch')}
                    onClick={() => {
                      setSearch('');
                      input.current?.focus();
                    }}
                  >
                    <X size={18} aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
          </Field>
        )}
        {author && (
          <button
            type="button"
            className="chip saved-filter"
            aria-label={t('savedReplies.clearFilter', { name: author })}
            onClick={() => setParams({}, { replace: true })}
          >
            <span>
              <Trans i18nKey="savedReplies.filter" values={{ name: author }} components={{ assistant: <bdi /> }} />
            </span>
            <X className="saved-filter-icon" size={16} aria-hidden="true" />
          </button>
        )}
        {shown.length === 0 ? (
          <div className="saved-empty stack-8" role="status">
            {empty && <Bookmark size={24} aria-hidden="true" />}
            <h2>
              {!empty
                ? t('savedReplies.noMatches')
                : author
                  ? t('savedReplies.emptyFrom', { name: author })
                  : t('savedReplies.empty')}
            </h2>
            <p className="supporting">{empty ? t('savedReplies.emptyHint') : t('savedReplies.noMatchesHint')}</p>
          </div>
        ) : (
          <ul className="list-plain saved-list">
            {shown.map((reply) => (
              <li key={reply.id}>
                <Link
                  className="saved-row"
                  to={`${list}${assistantId ? '&' : '?'}reply=${reply.id}`}
                  state={{ fromSavedList: list }}
                >
                  <Kite kite={reply.kite} size="small" />
                  <span className="grow saved-summary">
                    <span className="saved-title" dir={dirOf(reply.title)}>
                      {highlight(reply.title, search)}
                    </span>
                    <SavedMeta reply={reply} />
                    <span className="supporting saved-excerpt" dir="auto">
                      {highlight(replyExcerpt(reply, search), search)}
                    </span>
                  </span>
                  <ChevronRight className="saved-arrow flip-rtl" size={16} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function highlight(text: string, search: string) {
  const query = search.trim().toLowerCase();
  const start = text.toLowerCase().indexOf(query);
  if (!query || start < 0) return text;
  const end = start + query.length;
  return (
    <>
      {text.slice(0, start)}
      <mark>{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  );
}

function SavedMeta({ reply, full = false }: { reply: SavedReply; full?: boolean }) {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const timeZone = me.user.timeZone ?? undefined;
  const day = (when: string | Date) => formatDate(when, { timeZone, dateStyle: 'short' });
  const saved = day(reply.savedAt);
  const date = full
    ? formatDate(reply.savedAt, { timeZone, dateStyle: 'medium', timeStyle: 'short' })
    : saved === day(new Date())
      ? t('savedReplies.today')
      : saved === day(new Date(Date.now() - 86_400_000))
        ? t('savedReplies.yesterday')
        : formatDate(reply.savedAt, { timeZone, month: 'short', day: 'numeric', year: 'numeric' });
  return (
    <span className={full ? 'supporting grow' : 'supporting'}>
      <Trans
        i18nKey={
          reply.groupName
            ? full
              ? 'savedReplies.savedAtGroup'
              : 'savedReplies.metaGroup'
            : full
              ? 'savedReplies.savedAt'
              : 'savedReplies.meta'
        }
        values={{ name: reply.assistantName, group: reply.groupName ?? '', date }}
        components={{
          assistant: <bdi className={full ? 'label' : undefined} />,
          group: <bdi />,
          date: <time dateTime={reply.savedAt} />,
        }}
      />
    </span>
  );
}

function Reader({ reply, scope, onRemoved }: { reply: SavedReply; scope: SavedScope; onRemoved: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const article = useRef<HTMLElement>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const remove = async (confirmed = false) => {
    setFailed(false);
    setBusy(true);
    try {
      await removeSavedReply(client, scope, reply.id, confirmed);
      // The person may already have gone back while the request was in flight.
      if (article.current) onRemoved();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) setConfirm(true);
      else {
        setConfirm(false);
        setFailed(true);
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <article ref={article} className="saved-content stack-24">
      <div className="stack">
        <h1 dir={dirOf(reply.title)}>{reply.title}</h1>
        <div className="row">
          <Kite kite={reply.kite} size="small" />
          <SavedMeta reply={reply} full />
        </div>
      </div>
      <Markdown text={replyBody(reply)} />
      {reply.sources.length > 0 && <Sources sources={reply.sources} />}
      <footer className="delete-row">
        {reply.messageId === null && <p className="supporting">{t('savedReplies.originalGone')}</p>}
        {failed && <Notice tone="error">{t('savedReplies.removeFailed')}</Notice>}
        <Button
          variant="danger-outline"
          busy={busy}
          onClick={() => (reply.messageId === null ? setConfirm(true) : void remove())}
        >
          {!busy && <BookmarkMinus size={16} aria-hidden="true" />}
          {t('savedReplies.remove')}
        </Button>
      </footer>
      <ConfirmDialog
        open={confirm}
        title={t('savedReplies.confirmTitle')}
        body={
          <>
            <strong dir={dirOf(reply.title)}>{reply.title}</strong>
            <p>{t('savedReplies.confirmBody')}</p>
          </>
        }
        confirmLabel={t('savedReplies.confirmRemove')}
        busy={busy}
        onClose={() => setConfirm(false)}
        onConfirm={() => void remove(true)}
      />
    </article>
  );
}
