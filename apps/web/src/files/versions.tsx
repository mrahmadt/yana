import type { FileVersion, FileVersions } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Button } from '../components/ui';
import { formatDate } from '../i18n/format';
import { downloadAddress, type FileRef, NEW_TAB, viewAddress } from './files';

// The versions of a file: the present one, and the other one that is kept once an assistant changed it.
export const fileVersions = (id: string | null) => ({
  enabled: id !== null,
  queryKey: ['file-versions', id],
  queryFn: () => api<FileVersions>('GET', `/api/files/${id}/versions`),
});

type Shown = {
  file: FileRef;
  onView: (file: FileRef) => void;
  // The file as it is after Restore, for a place that shows its content.
  onRestored?: (file: FileRef) => void;
};

// Who changed a file and when, and the other version that is kept: to view, download or go back to. Nothing for a file
// that no assistant changed.
export function FileVersionsLine({ file, ...actions }: Shown) {
  const { data } = useQuery(fileVersions(file.id));
  return data?.kept ? <VersionsLine file={file} versions={data} {...actions} /> : null;
}

export function VersionsLine({ file, versions, onView, onRestored }: Shown & { versions: FileVersions }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { now, kept } = versions;
  if (!kept) return null;
  const refTo = ({ name, kind, version }: FileVersion): FileRef => ({ id: versions.id, name, kind, version });
  const other = file.version === kept.version;
  const undone = kept.version > now.version;
  const date = (at: string) => formatDate(at, { dateStyle: 'medium', timeStyle: 'short' });
  const changed = now.restoredAt
    ? t(now.original ? 'files.versions.originalRestored' : 'files.versions.restored', { date: date(now.restoredAt) })
    : now.changedAt &&
      (now.changedBy
        ? t('files.versions.changedBy', { name: now.changedBy, date: date(now.changedAt) })
        : t('files.versions.changed', { date: date(now.changedAt) }));
  const which = other
    ? t(
        undone
          ? 'files.versions.thisUndone'
          : kept.original
            ? 'files.versions.thisOriginal'
            : 'files.versions.thisBefore',
      )
    : t(
        undone
          ? 'files.versions.keptUndone'
          : kept.original
            ? 'files.versions.keptOriginal'
            : 'files.versions.keptBefore',
      );
  const restore = async () => {
    setBusy(true);
    setError(null);
    try {
      const after = await api<FileVersions>('POST', `/api/files/${versions.id}/restore`, { version: kept.version });
      queryClient.setQueryData(['file-versions', versions.id], after);
      onRestored?.(refTo(after.now));
    } catch (cause) {
      setError(errorText(cause));
      void queryClient.invalidateQueries({ queryKey: ['file-versions', versions.id] });
    }
    setBusy(false);
  };
  const viewed = other ? now : kept;
  const view = t(other ? 'files.versions.viewNow' : 'files.view');
  return (
    <div className="file-versions">
      <div className="tight" role="status">
        {!other && changed && (
          <span className="supporting" dir="auto">
            {changed}
          </span>
        )}
        <span className="label">{which}</span>
      </div>
      <div className="row">
        {viewed.kind === 'pdf' ? (
          <a className="button secondary" href={viewAddress(versions.id, viewed.version)} {...NEW_TAB}>
            {view}
          </a>
        ) : (
          <Button onClick={() => onView(refTo(viewed))}>{view}</Button>
        )}
        {!other && (
          <a className="button secondary" href={downloadAddress(versions.id, kept.version)} download={kept.name}>
            {t('files.download')}
          </a>
        )}
        <Button busy={busy} onClick={() => void restore()}>
          {t('files.versions.restore')}
        </Button>
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// What deleting a file means, in its question. `assistantName`: whose file it is, left out for a group's.
// `computer`: the assistant has one, where a copy of the file may be.
export function DeleteFileBody({
  assistantName,
  changed = false,
  computer = false,
}: {
  assistantName?: string;
  changed?: boolean;
  computer?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      <p>
        {assistantName === undefined ? t('files.groupDeleteBody') : t('files.deleteBody', { assistant: assistantName })}
      </p>
      {changed && <p>{t('files.versions.deletedToo')}</p>}
      {computer && assistantName !== undefined && <p>{t('files.deleteCopy', { assistant: assistantName })}</p>}
    </>
  );
}
