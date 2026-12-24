import type { AssistantView, FileNotice, FileView, GroupView } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Files, HardDrive, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { api, errorText } from '../api';
import { AskEnd, AskShell } from '../chat/ask-shell';
import type { Attachment } from '../chat/drafts';
import { listenToChats } from '../chat/events';
import { fileRemoved } from '../chat/removed-files';
import { ConfirmDialog, Dialog } from '../components/overlay';
import { Button, Notice } from '../components/ui';
import { i18n } from '../i18n';
import { formatBytes, formatDate } from '../i18n/format';
import { FileThumb } from './files';
import { DeleteFileBody } from './versions';

// What Files tells the person at the end of an assistant's chat, or of a group's: its files reached 100 MB, or which
// it has not used for 3 months. Read when the chat opens, when the server says they changed, and when the event
// stream starts again.
export function FileNotices({
  assistant,
  group = false,
  onFilesChanged,
}: {
  // Whose files: the assistant, or the group (`group`).
  assistant: Pick<AssistantView | GroupView, 'id' | 'name' | 'spaceId'>;
  group?: boolean;
  // A file was deleted or changed: the chat reads its messages again, so that their cards say so.
  onFilesChanged?: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const key = ['notices', assistant.id];
  const notices = useQuery({
    queryKey: key,
    queryFn: () => api<FileNotice[]>('GET', `/api/${group ? 'groups' : 'assistants'}/${assistant.id}/notices`),
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<{ notice: string; file: FileView } | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: listens for as long as the assistant's chat is open.
  useEffect(() => {
    const reload = () => void queryClient.invalidateQueries({ queryKey: ['notices', assistant.id] });
    return listenToChats({
      onOpen: reload,
      onEvent: (event) => {
        const own = event.type === 'notices' && event.assistantId === assistant.id;
        const ofGroup = event.type === 'group-files' && event.groupId === assistant.id;
        if (own || ofGroup) reload();
        if ((own && event.files) || ofGroup) onFilesChanged?.();
      },
    });
  }, [assistant.id]);

  // Each action is followed by reading the notices again, as the server has them now.
  const act = async (id: string, request: () => Promise<unknown>) => {
    setBusy(id);
    setError(null);
    setError(await noticeAction(request, () => queryClient.invalidateQueries({ queryKey: key })));
    setBusy(null);
  };
  const close = (notice: FileNotice) => act(notice.id, () => api('POST', `/api/notices/${notice.id}/close`));
  const files = () => queryClient.invalidateQueries({ queryKey: ['files', assistant.id] });

  if (!notices.data || notices.data.length === 0) return null;
  return (
    <div className="chat-notices">
      {notices.data.map((notice) => (
        <FileNoticeCard
          key={notice.id}
          notice={notice}
          name={assistant.name}
          group={group}
          busy={busy}
          error={error}
          asking={deleting !== null}
          onClose={() => void close(notice)}
          onReview={async () => {
            await close(notice);
            navigate(`/s/${assistant.spaceId}/${group ? 'g' : 'a'}/${assistant.id}/files`);
          }}
          onKeep={(file) =>
            void act(file.id, async () => {
              await api('PATCH', `/api/files/${file.id}`, { keep: true });
              await files();
            })
          }
          onDelete={(file) => setDeleting({ notice: notice.id, file })}
        />
      ))}
      <ConfirmDialog
        open={deleting !== null}
        title={t('files.deleteTitle', { name: deleting?.file.name ?? '' })}
        body={<DeleteFileBody assistantName={group ? undefined : assistant.name} changed={deleting?.file.changed} />}
        confirmLabel={t('files.deleteConfirm')}
        busy={deleting !== null && busy === deleting.file.id}
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (!deleting) return;
          const { notice, file } = deleting;
          void act(file.id, () =>
            deleteFromCard(notice, file.id, async () => {
              queryClient.removeQueries({ queryKey: ['file-text', file.id] });
              fileRemoved(file.id);
              onFilesChanged?.();
              await files();
            }),
          ).then(() => setDeleting(null));
        }}
      />
    </div>
  );
}

// An action on a notice: its error, if any, for the card. The notices are read again after it, whatever happened: a
// card that changed meanwhile (a file used or kept since) shows as it is now.
export async function noticeAction(
  request: () => Promise<unknown>,
  reload: () => Promise<unknown>,
): Promise<string | null> {
  let error: string | null = null;
  try {
    await request();
  } catch (cause) {
    error = errorText(cause);
  }
  await reload();
  return error;
}

// Deletes a file from the card of unused files. The server refuses (409) a file that left the card since; only a
// deletion that happened is followed by `afterDelete`.
export async function deleteFromCard(
  noticeId: string,
  fileId: string,
  afterDelete: () => Promise<void>,
  request: typeof api = api,
): Promise<void> {
  await request('POST', `/api/notices/${noticeId}/files/${fileId}/delete`);
  await afterDelete();
}

// The card names this many of the unused files; the window has them all.
const NAMED = 3;

// One notice, as a card that asks. `busy`: the id of the notice or file whose action is on its way.
export function FileNoticeCard({
  notice,
  name,
  group = false,
  busy,
  error,
  asking = false,
  onReview,
  onClose,
  onKeep,
  onDelete,
}: {
  notice: FileNotice;
  name: string;
  group?: boolean;
  busy: string | null;
  error: string | null;
  asking?: boolean;
  onReview: () => void;
  onClose: () => void;
  onKeep: (file: FileView) => void;
  onDelete: (file: FileView) => void;
}) {
  const { t } = useTranslation();
  const closing = busy === notice.id;
  const [looking, setLooking] = useState(false);
  const id = useId();
  const notNow = (
    <Button variant="quiet" disabled={closing} onClick={onClose}>
      {t('files.notices.notNow')}
    </Button>
  );
  if (notice.kind === 'storage')
    return (
      <AskShell
        id={id}
        icon={HardDrive}
        title={t('files.notices.storage', { name })}
        from={t('files.notices.storageText')}
      >
        <AskEnd error={error}>
          <Button busy={closing} onClick={onReview}>
            {t('files.notices.review')}
          </Button>
          {notNow}
        </AskEnd>
      </AskShell>
    );
  const count = notice.files.length;
  const first = notice.files.slice(0, NAMED);
  const unused = (
    <Trans
      i18nKey={group ? 'files.notices.groupUnused' : 'files.notices.unused'}
      count={count}
      values={{ name }}
      components={{ name: <bdi /> }}
    />
  );
  const size = formatBytes(notice.files.reduce((sum, file) => sum + file.size, 0));
  return (
    <AskShell
      id={id}
      icon={Files}
      title={t('files.notices.keepThese', { count })}
      from={<Trans i18nKey="files.notices.withSize" values={{ size }} components={{ what: <span>{unused}</span> }} />}
    >
      <p className="notice-names">
        {count > NAMED ? (
          <Trans
            i18nKey="files.notices.andMore"
            count={count - NAMED}
            components={{ names: <span>{names(first)}</span> }}
          />
        ) : (
          names(first)
        )}
      </p>
      <AskEnd error={looking ? null : error}>
        <Button onClick={() => setLooking(true)}>{t('files.notices.look', { count })}</Button>
        {notNow}
      </AskEnd>
      <Dialog
        open={looking}
        title={t('files.notices.keepThese', { count })}
        intro={unused}
        onClose={() => setLooking(false)}
      >
        {looking && (
          <UnusedFiles
            files={notice.files}
            name={name}
            group={group}
            busy={busy}
            asking={asking}
            onKeep={onKeep}
            onDelete={onDelete}
          />
        )}
        {looking && error && <Notice tone="error">{error}</Notice>}
      </Dialog>
    </AskShell>
  );
}

// The files' names as a list in the interface's language, each in its own direction.
const names = (files: FileView[]) =>
  new Intl.ListFormat(i18n.language, { type: 'unit', style: 'short' })
    .formatToParts(files.map((file) => file.name))
    .map((part, i) =>
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts have no other name, and two files may share theirs.
      part.type === 'element' ? <bdi key={i}>{part.value}</bdi> : part.value,
    );

// Each of the unused files, with its two choices. `asking`: whether a deletion waits for a yes, over this window.
export function UnusedFiles({
  files,
  name,
  group,
  busy,
  asking = false,
  onKeep,
  onDelete,
}: {
  files: FileView[];
  name: string;
  group: boolean;
  busy: string | null;
  asking?: boolean;
  onKeep: (file: FileView) => void;
  onDelete: (file: FileView) => void;
}) {
  const { t } = useTranslation();
  const list = useRef<HTMLUListElement>(null);
  const pressed = useRef(0);
  const count = files.length;
  const had = useRef(count);
  // A file that was kept or deleted leaves the list with its buttons: the keyboard goes on from the next one.
  useEffect(() => {
    if (asking || had.current === count) return;
    had.current = count;
    // After the browser has closed the question.
    const timer = setTimeout(() => {
      const row = list.current?.children[Math.min(pressed.current, count - 1)];
      if (!list.current?.contains(document.activeElement)) row?.querySelector('button')?.focus();
    });
    return () => clearTimeout(timer);
  }, [asking, count]);
  return (
    <>
      <ul ref={list} className="notice-files">
        {files.map((file, i) => (
          <li key={file.id} className="notice-file">
            <FileThumb file={file} />
            <span className="notice-file-text">
              <bdi className="file-name">{file.name}</bdi>
              <span className="supporting">
                {file.lastUsedAt
                  ? t('files.notices.fileUsed', {
                      size: formatBytes(file.size),
                      used: formatDate(file.lastUsedAt, { dateStyle: 'medium' }),
                    })
                  : t('files.notices.fileAdded', {
                      size: formatBytes(file.size),
                      date: formatDate(file.createdAt, { dateStyle: 'medium' }),
                    })}
              </span>
            </span>
            <span className="notice-file-actions">
              <Button
                busy={busy === file.id}
                aria-label={t('files.notices.keepNamed', { name: file.name })}
                onClick={() => {
                  pressed.current = i;
                  onKeep(file);
                }}
              >
                {t('files.notices.keep')}
              </Button>
              <button
                type="button"
                className="icon-button"
                disabled={busy === file.id}
                aria-label={t('files.deleteNamed', { name: file.name })}
                title={t('files.deleteNamed', { name: file.name })}
                onClick={() => {
                  pressed.current = i;
                  onDelete(file);
                }}
              >
                <Trash2 size={18} aria-hidden="true" />
              </button>
            </span>
          </li>
        ))}
      </ul>
      <p className="supporting">
        {group ? t('files.notices.groupUnusedHelp') : t('files.notices.unusedHelp', { name })}
      </p>
    </>
  );
}

// Whether the box says that the chat's model cannot see: only when the server said so, and a picture is ready to go.
export const showsCannotSee = (seesImages: boolean | undefined, attached: Attachment[]) =>
  seesImages === false && attached.some((item) => item.file?.kind === 'image');

// Above the message box: the chat's model cannot see the pictures waiting there. They go anyway, as references, and
// stay in Files; when another model of the server sees pictures, Settings is where to choose it.
export function CannotSee({ assistant, elsewhere }: { assistant: AssistantView; elsewhere: boolean }) {
  return (
    <div className="composer-notice">
      <Notice>
        <p>
          {elsewhere ? (
            <Trans
              i18nKey="files.cannotSeeElsewhere"
              values={{ name: assistant.name }}
              components={{ settings: <Link to={`/settings/assistant/${assistant.id}/model`} /> }}
            />
          ) : (
            <Trans i18nKey="files.cannotSee" values={{ name: assistant.name }} />
          )}
        </p>
      </Notice>
    </div>
  );
}
