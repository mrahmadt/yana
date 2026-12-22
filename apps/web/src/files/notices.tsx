import type { AssistantView, FileNotice, FileView, GroupView } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { api, errorText } from '../api';
import type { Attachment } from '../chat/drafts';
import { listenToChats } from '../chat/events';
import { fileRemoved } from '../chat/removed-files';
import { ConfirmDialog } from '../components/overlay';
import { Button, Notice } from '../components/ui';
import { formatBytes, formatDate } from '../i18n/format';
import { FileThumb } from './files';

// What Files tells the person at the end of an assistant's chat, or of a group's: its files reached 100 MB, or which
// it has not used for 3 months. Read when the chat opens, when the server says they changed, and when the event
// stream starts again.
export function FileNotices({
  assistant,
  group = false,
  onFileDeleted,
}: {
  // Whose files: the assistant, or the group (`group`).
  assistant: Pick<AssistantView | GroupView, 'id' | 'name' | 'spaceId'>;
  group?: boolean;
  // A file was deleted: the chat reads its messages again, so that their cards show it removed.
  onFileDeleted?: () => void;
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
        if (event.type === 'notices' && event.assistantId === assistant.id) reload();
        if (event.type === 'group-files' && event.groupId === assistant.id) reload();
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
        body={<p>{group ? t('files.groupDeleteBody') : t('files.deleteBody', { assistant: assistant.name })}</p>}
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
              onFileDeleted?.();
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

// One notice, in Clarity's notice look. `busy`: the id of the notice or file whose action is on its way.
export function FileNoticeCard({
  notice,
  name,
  group = false,
  busy,
  error,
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
  onReview: () => void;
  onClose: () => void;
  onKeep: (file: FileView) => void;
  onDelete: (file: FileView) => void;
}) {
  const { t } = useTranslation();
  const closing = busy === notice.id;
  if (notice.kind === 'storage')
    return (
      <Notice>
        <p>{t('files.notices.storage', { name })}</p>
        {error && <p className="field-error">{error}</p>}
        <div className="row">
          <Button busy={closing} onClick={onReview}>
            {t('files.notices.review')}
          </Button>
          <button type="button" className="button quiet" disabled={closing} onClick={onClose}>
            {t('files.notices.notNow')}
          </button>
        </div>
      </Notice>
    );
  return (
    <Notice>
      <p className="label">{t(group ? 'files.notices.groupUnused' : 'files.notices.unused', { name })}</p>
      <ul className="notice-files">
        {notice.files.map((file) => (
          <li key={file.id} className="notice-file">
            <span className="notice-file-main">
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
            </span>
            <span className="notice-file-actions">
              <Button
                busy={busy === file.id}
                aria-label={t('files.notices.keepNamed', { name: file.name })}
                onClick={() => onKeep(file)}
              >
                {t('files.notices.keep')}
              </Button>
              <Button
                variant="danger-outline"
                disabled={busy === file.id}
                aria-label={t('files.deleteNamed', { name: file.name })}
                onClick={() => onDelete(file)}
              >
                {t('common.delete')}
              </Button>
            </span>
          </li>
        ))}
      </ul>
      <p className="supporting">
        {group ? t('files.notices.groupUnusedHelp') : t('files.notices.unusedHelp', { name })}
      </p>
      {error && <p className="field-error">{error}</p>}
      <div className="row">
        <button type="button" className="button quiet" disabled={closing} onClick={onClose}>
          {t('files.notices.notNow')}
        </button>
      </div>
    </Notice>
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
