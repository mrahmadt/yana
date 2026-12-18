import type { AssistantView, FileView } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Download, Eye, MessageCircle, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { ConfirmDialog, RowMenu } from '../components/overlay';
import { Button, Notice } from '../components/ui';
import { attachState, downloadAddress, FileIcon, FilePreview, type FileRef, uploadFile } from '../files/files';
import { formatBytes, formatDate } from '../i18n/format';

// An assistant's files: what was attached in its chat or uploaded here.
export function FilesPage() {
  const { t } = useTranslation();
  const { spaceId = '', assistantId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const assistant = useQuery({
    queryKey: ['assistant', assistantId],
    queryFn: () => api<AssistantView>('GET', `/api/assistants/${assistantId}`),
  });
  const files = useQuery({
    queryKey: ['files', assistantId],
    queryFn: () => api<FileView[]>('GET', `/api/assistants/${assistantId}/files`),
  });
  const picker = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<FileRef | null>(null);
  const [deleting, setDeleting] = useState<FileView | null>(null);
  const [removing, setRemoving] = useState(false);
  const reload = () => queryClient.invalidateQueries({ queryKey: ['files', assistantId] });
  const chat = `/s/${spaceId}/a/${assistantId}`;

  if (assistant.isPending || files.isPending) return <Loading shape="rows" label={t('files.loading')} page />;
  if (!assistant.data || !files.data)
    return <Notice tone="error">{(assistant.error ?? files.error)?.message ?? t('common.notFound')}</Notice>;
  const name = assistant.data.name;

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      await uploadFile(assistantId, file);
      await reload();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setUploading(false);
    }
  };

  const remove = async (file: FileView) => {
    setRemoving(true);
    setError(null);
    try {
      await api('DELETE', `/api/files/${file.id}`);
      // Its preview is not shown again from what was read before.
      queryClient.removeQueries({ queryKey: ['file-text', file.id] });
    } catch (cause) {
      setError(errorText(cause));
    }
    setRemoving(false);
    setDeleting(null);
    await reload();
  };

  const sendToChat = (file: FileRef) => navigate(chat, { state: attachState(assistantId, file) });

  return (
    <div className="files-page">
      <header className="page-head">
        <Link
          to={chat}
          className="icon-button"
          aria-label={t('files.backTo', { name })}
          title={t('files.backTo', { name })}
        >
          <ArrowLeft size={18} className="flip-rtl" aria-hidden="true" />
        </Link>
        <h1>{t('files.title', { name })}</h1>
        <span className="grow" />
        <Button variant="primary" busy={uploading} onClick={() => picker.current?.click()}>
          {!uploading && <Upload size={16} aria-hidden="true" />}
          <span className="files-upload-words">{t('files.upload')}</span>
        </Button>
        <input
          ref={picker}
          type="file"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            // The same file can be picked again.
            event.target.value = '';
            void upload(file);
          }}
        />
      </header>
      <div className="files-content stack">
        <p className="supporting">{t('files.intro', { name })}</p>
        {error && <Notice tone="error">{error}</Notice>}
        {files.data.length === 0 ? (
          <p className="files-empty supporting">{t('files.empty')}</p>
        ) : (
          <ul className="file-rows">
            {files.data.map((file) => (
              <FileRow
                key={file.id}
                file={file}
                onView={() => setPreviewing(file)}
                onUse={() => sendToChat(file)}
                onDelete={() => setDeleting(file)}
              />
            ))}
          </ul>
        )}
      </div>
      <FilePreview file={previewing} onClose={() => setPreviewing(null)} onUse={sendToChat} />
      <ConfirmDialog
        open={deleting !== null}
        title={t('files.deleteTitle', { name: deleting?.name ?? '' })}
        body={<p>{t('files.deleteBody', { assistant: name })}</p>}
        confirmLabel={t('files.deleteConfirm')}
        busy={removing}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && void remove(deleting)}
      />
    </div>
  );
}

// One file: its icon, name and details, and what can be done with it: icons on a wide screen, ⋯ on a narrow one.
export function FileRow({
  file,
  onView,
  onUse,
  onDelete,
}: {
  file: FileView;
  onView: () => void;
  onUse: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const { name } = file;
  const download = () => {
    const link = document.createElement('a');
    link.href = downloadAddress(file.id);
    link.download = name;
    link.click();
  };
  return (
    <li className="file-row">
      <span className="file-tile">
        <FileIcon kind={file.kind} size={20} />
      </span>
      <span className="file-row-text">
        <button type="button" className="file-row-name" onClick={onView}>
          <bdi>{name}</bdi>
        </button>
        <span className="supporting">
          {t('files.meta', {
            kind: t(`files.kinds.${file.kind}`),
            size: formatBytes(file.size),
            date: formatDate(file.createdAt, { dateStyle: 'medium' }),
          })}
        </span>
      </span>
      <span className="file-row-actions">
        <button
          type="button"
          className="icon-button"
          aria-label={t('files.useNamedInChat', { name })}
          title={t('files.useNamedInChat', { name })}
          onClick={onUse}
        >
          <MessageCircle size={18} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={t('files.viewNamed', { name })}
          title={t('files.viewNamed', { name })}
          onClick={onView}
        >
          <Eye size={18} aria-hidden="true" />
        </button>
        <a
          className="icon-button"
          href={downloadAddress(file.id)}
          download={name}
          aria-label={t('files.downloadNamed', { name })}
          title={t('files.downloadNamed', { name })}
        >
          <Download size={18} aria-hidden="true" />
        </a>
        <button
          type="button"
          className="icon-button"
          aria-label={t('files.deleteNamed', { name })}
          title={t('files.deleteNamed', { name })}
          onClick={onDelete}
        >
          <Trash2 size={18} aria-hidden="true" />
        </button>
      </span>
      <span className="file-row-menu">
        <RowMenu
          label={t('files.moreActions', { name })}
          items={[
            { label: t('files.useInChat'), onSelect: onUse },
            { label: t('files.view'), onSelect: onView },
            { label: t('files.download'), onSelect: download },
            { label: t('common.delete'), danger: true, onSelect: onDelete },
          ]}
        />
      </span>
    </li>
  );
}
