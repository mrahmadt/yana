import type { AssistantView, ChatMatches, CompactResult, Me, ResetPreview } from '@app/contracts';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Waiting } from '../components/loading';
import { ConfirmDialog, Dialog } from '../components/overlay';
import { Notice } from '../components/ui';
import { formatNumber } from '../i18n/format';
import { ChatDetails, ChatDetailsTitle } from './chat-details';
import { ChatSearch, ChatSearchTitle } from './chat-search';
import { CommandDescription } from './command-menu';
import { type Command, commands } from './commands';

type Result =
  | { kind: 'help' | 'usage' | 'about' | 'compact' }
  | { kind: 'find'; data: ChatMatches; query: string }
  | { kind: 'reset'; data: ResetPreview }
  | { kind: 'notice' | 'error'; text: string };

type Inspect = Exclude<Command, 'files' | 'settings' | 'stop'>;

// Run actions on submission, never from a suggestion, a render or a saved draft.
export function useCommandResults(
  chatId: string | null,
  // Missing in a group's chat, which has no commands.
  assistant: AssistantView | undefined,
  deletedThrough: number,
  reset: (preview: ResetPreview) => Promise<void>,
  me: Me,
  // Show in chat: loads the chat back to a message, and goes to it.
  inChat: { load: (seq: number, wanted: () => boolean) => Promise<void>; show: (seq: number) => void },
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
  const name = assistant?.name ?? '';
  const details = shown?.kind === 'about' || shown?.kind === 'usage' ? shown.kind : null;
  const search = shown?.kind === 'find' ? shown : null;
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
          <Waiting label={deleting ? t('chat.commands.reset.deleting') : waiting} kite={assistant?.kite} />
        </div>
      ) : shown?.kind === 'notice' || shown?.kind === 'error' ? (
        <div className="composer-problem">
          <Notice tone={shown.kind === 'error' ? 'error' : 'information'}>{shown.text}</Notice>
        </div>
      ) : null,
    dialogs: (
      <>
        <Dialog
          open={shown?.kind === 'help' || !!details || !!search}
          className={details ? 'chat-details' : search ? 'chat-search' : undefined}
          title={
            details && assistant ? (
              <ChatDetailsTitle assistant={assistant} />
            ) : search ? (
              <ChatSearchTitle query={search.query} data={search.data} />
            ) : (
              t('chat.commands.title')
            )
          }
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
          {search && chatId && assistant && (
            <ChatSearch
              assistant={assistant}
              data={search.data}
              query={search.query}
              chatId={chatId}
              timeZone={me.user.timeZone ?? undefined}
              load={inChat.load}
              onShow={(seq) => {
                closeDialog();
                inChat.show(seq);
              }}
              // A late page belongs only to the search that asked for it.
              onChange={(data) => setResult((current) => (current === search ? { ...search, data } : current))}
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
