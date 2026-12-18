import { FILE_MAX_BYTES, type FileKind, type FileText as FileTextView, type FileView } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Code, Download, FileText, FileX, Loader2, MessageCircle, Sheet, X } from 'lucide-react';
import { createContext, type ReactNode, useEffect } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { ApiError, api } from '../api';
import { Markdown } from '../chat/markdown';
import { Loading } from '../components/loading';
import { Dialog } from '../components/overlay';
import { Button, Notice } from '../components/ui';
import { i18n } from '../i18n';
import { parseCsv, separatorOf } from './csv';

// A file as a card, a chip or a preview needs it.
export type FileRef = { id: string; name: string; kind: FileKind };

// The most rows of a CSV file that its preview shows.
export const PREVIEW_ROWS = 200;

// Router state that puts a file on the next message of an assistant's chat ("Use in chat").
export type AttachState = { attach: FileRef & { assistantId: string } };

export const attachState = (assistantId: string, file: FileRef): AttachState => ({
  attach: { assistantId, id: file.id, name: file.name, kind: file.kind },
});

// Adds a file to an assistant's Files. A file larger than the server takes is refused here, with the server's words.
export async function uploadFile(assistantId: string, file: File): Promise<FileView> {
  if (file.size > FILE_MAX_BYTES) throw new ApiError(i18n.t('files.tooLarge'), 400);
  return api<FileView>('POST', `/api/assistants/${assistantId}/files`, file, {
    'content-type': 'application/octet-stream',
    'x-file-name': encodeURIComponent(file.name),
  });
}

// A download counts as a use: the lists that show when a file was last used are read again once the server has it.
export function useAfterDownload(): () => void {
  const queryClient = useQueryClient();
  return () => {
    setTimeout(() => void queryClient.invalidateQueries({ queryKey: ['files'] }), DOWNLOAD_SETTLE_MS);
  };
}
const DOWNLOAD_SETTLE_MS = 1000;

// Opens a file's preview from inside a chat: a file that a reply read or shared.
export const OpenFile = createContext<((file: FileRef) => void) | null>(null);

export const downloadAddress = (id: string) => `/api/files/${id}/content`;

export function FileIcon({ kind, size = 18 }: { kind: FileKind; size?: number }) {
  const Icon = kind === 'csv' ? Sheet : kind === 'code' ? Code : FileText;
  return <Icon size={size} className="file-icon" aria-hidden="true" />;
}

// The file of a person's message, above its bubble: its name, opening its preview. A deleted file stays as its name.
export function FileCard({
  file,
  onOpen,
}: {
  file: { id: string | null; name: string; kind: FileKind };
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  if (file.id === null)
    return (
      <div className="file-card removed">
        <FileX size={18} className="file-icon" aria-hidden="true" />
        <span>
          <Trans i18nKey="files.removedCard" values={{ name: file.name }} components={{ name: <bdi /> }} />
        </span>
      </div>
    );
  return (
    <button type="button" className="file-card" aria-label={t('files.preview', { name: file.name })} onClick={onOpen}>
      <FileIcon kind={file.kind} />
      <bdi className="file-name">{file.name}</bdi>
    </button>
  );
}

// The file waiting to go with the next message. While it uploads it shows so; × only takes it off the message.
export function AttachChip({
  name,
  kind,
  uploading,
  onRemove,
}: {
  name: string;
  kind: FileKind | null;
  uploading: boolean;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="attach-chip" aria-busy={uploading || undefined}>
      {uploading ? (
        <Loader2 size={16} className="spinner file-icon" aria-hidden="true" />
      ) : (
        <FileIcon kind={kind ?? 'text'} size={16} />
      )}
      <bdi className="file-name">{name}</bdi>
      {uploading && <span className="supporting">{t('files.uploading')}</span>}
      <button
        type="button"
        className="icon-button small"
        aria-label={t('files.remove', { name })}
        title={t('files.remove', { name })}
        onClick={onRemove}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

// A file's text, shown as its kind reads best: Markdown formatted, CSV as a table, the rest as it is.
export function FileBody({ file }: { file: FileTextView }) {
  const { t } = useTranslation();
  let body: ReactNode;
  if (file.kind === 'markdown') body = <Markdown text={file.text} />;
  else if (file.kind === 'csv') {
    // The first row is the heading; the rows shown are the ones under it.
    const table = parseCsv(file.text, { separator: separatorOf(file.name), maxRows: PREVIEW_ROWS + 1 });
    const [head, ...rows] = table.rows;
    const count = Math.max(table.total - 1, 0);
    body = (
      <>
        {count > PREVIEW_ROWS && <p className="supporting">{t('files.showingRows', { shown: PREVIEW_ROWS, count })}</p>}
        <div className="file-table">
          <table>
            {head && (
              <thead>
                <tr>
                  {head.map((cell, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: the columns of a file are fixed.
                    <th key={index} dir="auto">
                      {cell}
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {rows.map((row, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the rows of a file are fixed.
                <tr key={index}>
                  {row.map((cell, column) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: as above.
                    <td key={column} dir="auto">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  } else
    body = (
      // Code reads left to right; plain text reads as its own words do.
      <pre className="file-text" dir={file.kind === 'text' ? 'auto' : 'ltr'}>
        {file.text}
      </pre>
    );
  return (
    <>
      {body}
      {file.truncated && <p className="supporting">{t('files.truncated')}</p>}
    </>
  );
}

// A file's preview, in a dialog: its text, Use in chat, Download and Close.
export function FilePreview({
  file,
  onClose,
  onUse,
}: {
  file: FileRef | null;
  onClose: () => void;
  onUse: (file: FileRef) => void;
}) {
  const { t } = useTranslation();
  const text = useQuery({
    enabled: file !== null,
    queryKey: ['file-text', file?.id],
    queryFn: () => api<FileTextView>('GET', `/api/files/${file?.id}/text`),
  });
  // A view counts as a use: the lists that show when a file was last used are read again.
  const queryClient = useQueryClient();
  const afterDownload = useAfterDownload();
  useEffect(() => {
    if (text.dataUpdatedAt > 0) void queryClient.invalidateQueries({ queryKey: ['files'] });
  }, [text.dataUpdatedAt, queryClient]);
  const name = file?.name ?? '';
  const gone = text.error instanceof ApiError && text.error.status === 404;
  return (
    <Dialog
      open={file !== null}
      className="file-preview"
      title={
        <span className="file-preview-title">
          {file && <FileIcon kind={file.kind} />}
          <bdi className="file-name">{name}</bdi>
        </span>
      }
      onClose={onClose}
      actions={
        file &&
        !gone && (
          <>
            <Button variant="tonal" className="wide-only" onClick={() => onUse(file)}>
              <MessageCircle size={16} aria-hidden="true" />
              {t('files.useInChat')}
            </Button>
            <button
              type="button"
              className="icon-button narrow-only"
              aria-label={t('files.useNamedInChat', { name })}
              title={t('files.useNamedInChat', { name })}
              onClick={() => onUse(file)}
            >
              <MessageCircle size={18} aria-hidden="true" />
            </button>
            <a
              className="icon-button"
              href={downloadAddress(file.id)}
              download={name}
              onClick={afterDownload}
              aria-label={t('files.downloadNamed', { name })}
              title={t('files.downloadNamed', { name })}
            >
              <Download size={18} aria-hidden="true" />
            </a>
          </>
        )
      }
    >
      <div className="file-preview-body">
        {text.isPending && <Loading label={t('files.opening', { name })} />}
        {gone && <Notice>{t('files.deleted')}</Notice>}
        {text.isError && !gone && <Notice tone="error">{text.error.message}</Notice>}
        {text.data && !text.isError && <FileBody file={text.data} />}
      </div>
    </Dialog>
  );
}
