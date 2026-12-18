import type { AssistantView, ChatMatches, CompactResult, Me, ResetPreview } from '@app/contracts';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Waiting } from '../components/loading';
import { ConfirmDialog, Dialog } from '../components/overlay';
import { Button, Notice } from '../components/ui';
import { formatDate, formatNumber } from '../i18n/format';
import { ChatDetails, ChatDetailsTitle } from './chat-details';
import { CommandDescription } from './command-menu';
import { type Command, commands } from './commands';
import { dirOf } from './direction';

type Result =
  | { kind: 'help' | 'usage' | 'about' | 'compact' }
  | { kind: 'find'; data: ChatMatches; query: string }
  | { kind: 'reset'; data: ResetPreview }
  | { kind: 'notice' | 'error'; text: string };

type Inspect = Exclude<Command, 'files' | 'settings' | 'stop'>;

// Run actions on submission, never from a suggestion, a render or a saved draft.
export function useCommandResults(
  chatId: string | null,
  assistant: AssistantView,
  deletedThrough: number,
  reset: (preview: ResetPreview) => Promise<void>,
  me: Me,
) {
  const { t } = useTranslation();
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState<Inspect | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [seen, setSeen] = useState(deletedThrough);
  // A reset from another page also invalidates open results. A late response has the old boundary.
  const shown = seen === deletedThrough ? result : null;
  // The browser can deliver a dialog's close event after the command's feedback has arrived.
  const closeDialog = () =>
    setResult((current) => (current?.kind === 'notice' || current?.kind === 'error' ? current : null));
  const notice = (text: string) => {
    setSeen(deletedThrough);
    setResult({ kind: 'notice', text });
  };
  const clearNotice = () => {
    if (result?.kind === 'notice' || result?.kind === 'error') setResult(null);
  };

  function run(command: Inspect, argument: string) {
    if (busy || !chatId) return;
    setSeen(deletedThrough);
    // /compact only opens the question. Its confirm button starts the request.
    if (command === 'find' || command === 'reset-messages') return request(command, argument);
    setResult({ kind: command });
  }

  async function request(command: 'find' | 'reset-messages' | 'compact', argument = '') {
    if (busy || !chatId) return;
    setResult(null);
    setBusy(command);
    const path = `/api/chats/${chatId}/${command}`;
    try {
      switch (command) {
        case 'find':
          setResult({ kind: command, query: argument, data: await api<ChatMatches>('POST', path, { text: argument }) });
          break;
        case 'compact': {
          const { status } = await api<CompactResult>('POST', path);
          setResult({ kind: status === 'failed' ? 'error' : 'notice', text: t(`chat.commands.compact.${status}`) });
          break;
        }
        case 'reset-messages': {
          const data = await api<ResetPreview>('GET', path);
          if (data.remove) setResult({ kind: 'reset', data });
          else notice(t('chat.commands.reset.nothing'));
          break;
        }
      }
    } catch (error) {
      setResult({ kind: 'error', text: errorText(error) });
    } finally {
      setBusy(null);
    }
  }

  async function confirm(preview: ResetPreview) {
    // After confirmation the request cannot be cancelled. Replace the choices with progress.
    setResult(null);
    setDeleting(true);
    try {
      await reset(preview);
      setSeen(preview.throughSeq);
      setResult({
        kind: 'notice',
        text: t('chat.commands.reset.deleted', { count: preview.remove, amount: formatNumber(preview.remove) }),
      });
    } catch (error) {
      setResult({ kind: 'error', text: errorText(error) });
    } finally {
      setDeleting(false);
    }
  }

  const preview = shown?.kind === 'reset' ? shown.data : null;
  const all = preview?.keep === 0;
  const name = assistant.name;
  const details = shown?.kind === 'about' || shown?.kind === 'usage' ? shown.kind : null;
  const title = shown?.kind === 'find' ? t('chat.commands.find', { query: shown.query }) : t('chat.commands.title');
  const waiting =
    busy === 'compact'
      ? t('chat.commands.compacting')
      : busy === 'reset-messages'
        ? t('chat.commands.checking')
        : busy === 'find'
          ? t('chat.commands.searching')
          : t('chat.commands.loading');
  return {
    run,
    notice,
    clearNotice,
    busy: busy !== null || deleting,
    feedback:
      busy || deleting ? (
        <div className="composer-problem">
          <Waiting label={deleting ? t('chat.commands.reset.deleting') : waiting} kite={assistant.kite} />
        </div>
      ) : shown?.kind === 'notice' || shown?.kind === 'error' ? (
        <div className="composer-problem">
          <Notice tone={shown.kind === 'error' ? 'error' : 'information'}>{shown.text}</Notice>
        </div>
      ) : null,
    dialogs: (
      <>
        <Dialog
          open={shown?.kind === 'help' || !!details || shown?.kind === 'find'}
          className={details ? 'chat-details' : undefined}
          title={details ? <ChatDetailsTitle assistant={assistant} /> : title}
          onClose={closeDialog}
        >
          {shown?.kind === 'help' && (
            <>
              <p>{t('chat.commands.helpIntro')}</p>
              <ul className="command-help">
                {commands.map((command) => (
                  <li className="command-row" key={command}>
                    <CommandDescription command={command} />
                  </li>
                ))}
              </ul>
              <p className="supporting">{t('chat.commands.helpAI')}</p>
            </>
          )}
          {details && chatId && <ChatDetails chatId={chatId} initial={details} />}
          {shown?.kind === 'find' && (
            <Matches
              name={name}
              results={shown.data}
              query={shown.query}
              chatId={chatId}
              timeZone={me.user.timeZone ?? undefined}
            />
          )}
        </Dialog>
        <ConfirmDialog
          open={shown?.kind === 'compact'}
          className="compact-confirm"
          variant="primary"
          title={t('chat.commands.compact.title')}
          confirmLabel={t('chat.commands.compact.confirm')}
          onConfirm={() => void request('compact')}
          onClose={closeDialog}
          body={
            <>
              <p>
                <Trans i18nKey="chat.commands.compact.body" values={{ name }} components={{ assistant: <bdi /> }} />
              </p>
              {me.memoryMode === 'basic' && <p className="supporting">{t('chat.commands.compact.memory', { name })}</p>}
            </>
          }
        />
        <ConfirmDialog
          open={!!preview}
          title={all ? t('chat.commands.reset.allTitle', { name }) : t('chat.commands.reset.title', { name })}
          confirmLabel={all ? t('chat.commands.reset.confirmAll') : t('chat.commands.reset.confirm')}
          onConfirm={() => preview && void confirm(preview)}
          onClose={closeDialog}
          body={
            preview && (
              <>
                <p>
                  {t('chat.commands.reset.remove', { count: preview.remove, amount: formatNumber(preview.remove) })}
                </p>
                <p>
                  {all
                    ? t('chat.commands.reset.empty')
                    : t('chat.commands.reset.keep', { count: preview.keep, amount: formatNumber(preview.keep) })}
                </p>
                <p>{t('chat.commands.reset.preserve')}</p>
              </>
            )
          }
        />
      </>
    ),
  };
}

function Matches({
  name,
  results,
  query,
  chatId,
  timeZone,
}: {
  name: string;
  results: ChatMatches;
  query: string;
  chatId: string | null;
  timeZone?: string;
}) {
  const { t } = useTranslation();
  const [page, setPage] = useState(results);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const earlier = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api<ChatMatches>('POST', `/api/chats/${chatId}/find`, {
        text: query,
        before: page.matches.at(-1)?.seq,
      });
      setPage({ ...next, matches: [...page.matches, ...next.matches] });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  if (!page.matches.length) return <p>{t('chat.commands.noMatches')}</p>;
  return (
    <>
      <ol className="command-matches stack">
        {page.matches.map((message) => (
          <li key={message.seq} className="stack-8">
            <div className="row spread">
              <bdi className="label">{message.role === 'user' ? t('chat.commands.you') : name}</bdi>
              <time className="supporting" dateTime={message.createdAt}>
                {formatDate(message.createdAt, { dateStyle: 'medium', timeStyle: 'short', timeZone })}
              </time>
            </div>
            <MatchText text={message.text} query={query} />
          </li>
        ))}
      </ol>
      {error && <Notice tone="error">{error}</Notice>}
      {page.hasEarlier && (
        <Button busy={busy} onClick={() => void earlier()}>
          {t('chat.commands.earlier')}
        </Button>
      )}
    </>
  );
}

// Plain text only: a match in an old message never reloads its pictures or runs its markup.
function MatchText({ text, query }: { text: string; query: string }) {
  const { t } = useTranslation();
  const [full, setFull] = useState(false);
  // Use offsets in the original text: lowercasing can expand a character before the hit (such as İ).
  const hit = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu').exec(text);
  if (!hit) return <p dir={dirOf(text)}>{text}</p>;
  const at = hit.index;
  const after = at + hit[0].length;
  const start = Math.max(0, at - 90);
  const end = after + 120;
  const long = start > 0 || end < text.length;
  return (
    <>
      <p dir={dirOf(text)}>
        {!full && start > 0 && '…'}
        {text.slice(full ? 0 : start, at)}
        <mark>{hit[0]}</mark>
        {text.slice(after, full ? undefined : end)}
        {!full && end < text.length && '…'}
      </p>
      {long && (
        <Button variant="tonal" aria-expanded={full} onClick={() => setFull(!full)}>
          {full ? t('chat.commands.less') : t('chat.commands.more')}
        </Button>
      )}
    </>
  );
}
