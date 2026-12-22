import {
  type AssistantDetail,
  type ChatEvent,
  type DescribingView,
  FILE_DESCRIPTION_MAX,
  FILE_FOLDER_MAX,
  type FileView,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Check,
  Download,
  Eye,
  Folder,
  FolderInput,
  FolderMinus,
  Loader2,
  MessageCircle,
  Pencil,
  TextCursorInput,
  Trash2,
  Upload,
} from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { api, errorText } from '../api';
import { runLimited } from '../chat/drafts';
import { listenToChats } from '../chat/events';
import { fileRemoved } from '../chat/removed-files';
import { Loading } from '../components/loading';
import { ConfirmDialog, Dialog, RowMenu } from '../components/overlay';
import { PageHead } from '../components/page-head';
import { Button, Field, Notice } from '../components/ui';
import {
  attachState,
  downloadAddress,
  FilePreview,
  type FileRef,
  FileThumb,
  NEW_TAB,
  openView,
  uploadFile,
  viewAddress,
} from '../files/files';
import { formatBytes, formatDate } from '../i18n/format';
import { useGroups } from './data';

// The folders of a list of files, by name, with how many files each holds.
export function foldersOf(files: FileView[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const file of files) if (file.folder) counts.set(file.folder, (counts.get(file.folder) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
}

// The files a folder chip shows: all of them, or those in one folder.
export const inFolder = (files: FileView[], folder: string | null) =>
  folder === null ? files : files.filter((file) => file.folder === folder);

// An assistant's files: what was attached in its chat or uploaded here. Or a group's (`groupId` in the address): what
// was attached in its chat, what its assistants wrote there and what was uploaded here. `assistantId` below is the
// owner's id, the group's then.
export function FilesPage() {
  const { t } = useTranslation();
  const { spaceId = '', assistantId: ownId = '', groupId = '' } = useParams();
  const assistantId = groupId || ownId;
  const base = groupId ? `/api/groups/${groupId}` : `/api/assistants/${assistantId}`;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const assistant = useQuery({
    queryKey: ['assistant', ownId],
    queryFn: () => api<AssistantDetail>('GET', `/api/assistants/${ownId}`),
    enabled: !groupId,
  });
  const groups = useGroups(groupId ? spaceId : undefined);
  const group = groups.data?.find((each) => each.id === groupId);
  const files = useQuery({
    queryKey: ['files', assistantId],
    queryFn: () => api<FileView[]>('GET', `${base}/files`),
  });
  // Whether the assistant describes new files, and with which model: said above the list while it does. In a group,
  // the first of its assistants that describes files does.
  const describing = useQuery({
    queryKey: ['describing', assistantId],
    queryFn: () => api<Describing>('GET', `${base}/describing`),
  });
  // A description written meanwhile: the list is read again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: listens for as long as the page is open.
  useEffect(
    () =>
      listenToChats({
        onOpen: () => {},
        onEvent: (event) => {
          if (filesChanged(event, assistantId) || (event.type === 'group-files' && event.groupId === groupId))
            void queryClient.invalidateQueries({ queryKey: ['files', assistantId] });
        },
      }),
    [assistantId],
  );
  const picker = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Why some of the files picked were not uploaded, one line each.
  const [refused, setRefused] = useState<{ name: string; reason: string }[]>([]);
  // The folder chip chosen; null shows every file.
  const [folder, setFolder] = useState<string | null>(null);
  const [moving, setMoving] = useState<FileView | null>(null);
  const [renaming, setRenaming] = useState<FileView | null>(null);
  const [previewing, setPreviewing] = useState<FileRef | null>(null);
  const [deleting, setDeleting] = useState<FileView | null>(null);
  const [removing, setRemoving] = useState(false);
  const reload = () => queryClient.invalidateQueries({ queryKey: ['files', assistantId] });
  const chat = groupId ? `/s/${spaceId}/g/${groupId}` : `/s/${spaceId}/a/${assistantId}`;

  if ((groupId ? groups.isPending : assistant.isPending) || files.isPending)
    return <Loading shape="rows" label={t('files.loading')} page />;
  const owner = groupId ? group : assistant.data;
  if (!owner || !files.data)
    return (
      <Notice tone="error">{(assistant.error ?? groups.error ?? files.error)?.message ?? t('common.notFound')}</Notice>
    );
  const name = owner.name;
  // Never missing while the assistant describes: until the server says with which models (or if it cannot), the line
  // shows without them. Uploading never waits for it. A group says it once the server named the assistant that does.
  const notice = describingNotice(describing.data, groupId ? false : assistant.data?.describeFiles);
  // Who writes the descriptions: the assistant, or in a group the one the server named.
  const describer = groupId ? describing.data?.assistant : { id: assistantId, name };

  const folders = foldersOf(files.data);
  // A folder that emptied is no longer a choice.
  const shownFolder = folder !== null && folders.some((item) => item.name === folder) ? folder : null;
  const shown = inFolder(files.data, shownFolder);

  // Files picked are uploaded one request each, three at a time.
  const upload = async (picked: File[]) => {
    if (picked.length === 0) return;
    setUploading(true);
    setError(null);
    setRefused([]);
    const failed: { name: string; reason: string }[] = [];
    await runLimited(
      picked.map((file) => async () => {
        try {
          await uploadFile(groupId ? { groupId } : assistantId, file, 'files');
        } catch (cause) {
          failed.push({ name: file.name, reason: errorText(cause) });
        }
      }),
    );
    setRefused(failed);
    setUploading(false);
    await reload();
  };

  const remove = async (file: FileView) => {
    setRemoving(true);
    setError(null);
    try {
      await api('DELETE', `/api/files/${file.id}`);
      // Its preview is not shown again from what was read before.
      queryClient.removeQueries({ queryKey: ['file-text', file.id] });
      fileRemoved(file.id);
    } catch (cause) {
      setError(errorText(cause));
    }
    setRemoving(false);
    setDeleting(null);
    await reload();
  };

  // The answer is the file as it is now: the list shows it at once, and is read again for when it was last used.
  const change = async (file: FileView, body: { description?: string; name?: string; folder?: string }) => {
    const saved = await api<FileView>('PATCH', `/api/files/${file.id}`, body);
    queryClient.setQueryData<FileView[]>(['files', assistantId], (list) =>
      list?.map((item) => (item.id === saved.id ? saved : item)),
    );
    void reload();
  };

  const sendToChat = (file: FileRef) => navigate(chat, { state: attachState(assistantId, file) });

  return (
    <div className="files-page">
      <div className="files-content stack-24">
        <PageHead
          // An assistant's files are a tab beside its chat; a group's are opened from its menu.
          back={
            groupId && (
              <Link
                to={chat}
                className="icon-button"
                aria-label={t('files.backTo', { name })}
                title={t('files.backTo', { name })}
              >
                <ArrowLeft size={18} className="flip-rtl" aria-hidden="true" />
              </Link>
            )
          }
          title={t('files.title', { name })}
          intro={groupId ? t('files.groupIntro') : t('files.intro', { name })}
          action={
            <>
              <Button variant="primary" busy={uploading} onClick={() => picker.current?.click()}>
                {!uploading && <Upload size={16} aria-hidden="true" />}
                <span className="files-upload-words">{t('files.upload')}</span>
              </Button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                  const picked = [...(event.target.files ?? [])];
                  // The same files can be picked again.
                  event.target.value = '';
                  void upload(picked);
                }}
              />
            </>
          }
        />
        {notice && describer && <DescribingLine assistantId={describer.id} name={describer.name} {...notice} />}
        {error && <Notice tone="error">{error}</Notice>}
        {refused.length > 0 && (
          <Notice tone="error">
            {refused.map((item) => (
              <p key={item.name}>
                <Trans
                  i18nKey="files.notUploaded"
                  values={{ name: item.name, reason: item.reason }}
                  components={{ name: <bdi /> }}
                />
              </p>
            ))}
          </Notice>
        )}
        {folders.length > 0 && (
          <FolderChips folders={folders} total={files.data.length} chosen={shownFolder} onChoose={setFolder} />
        )}
        {files.data.length === 0 ? (
          <p className="files-empty supporting">{t('files.empty')}</p>
        ) : (
          <ul className="file-rows">
            {shown.map((file) => (
              <FileRow
                key={file.id}
                file={file}
                onView={() => (file.kind === 'pdf' ? openView(file.id) : setPreviewing(file))}
                onUse={() => sendToChat(file)}
                onDelete={() => setDeleting(file)}
                onSave={(description) => change(file, { description })}
                onMove={() => setMoving(file)}
                onRename={() => setRenaming(file)}
                assistantName={groupId ? undefined : name}
              />
            ))}
          </ul>
        )}
      </div>
      <MoveDialog
        file={moving}
        folders={folders}
        onClose={() => setMoving(null)}
        onMove={async (file, to) => {
          await change(file, { folder: to });
          setMoving(null);
        }}
      />
      <RenameDialog
        file={renaming}
        onClose={() => setRenaming(null)}
        onRename={async (file, to) => {
          await change(file, { name: to });
          setRenaming(null);
        }}
      />
      <FilePreview file={previewing} onClose={() => setPreviewing(null)} onUse={sendToChat} />
      <ConfirmDialog
        open={deleting !== null}
        title={t('files.deleteTitle', { name: deleting?.name ?? '' })}
        body={<p>{groupId ? t('files.groupDeleteBody') : t('files.deleteBody', { assistant: name })}</p>}
        confirmLabel={t('files.deleteConfirm')}
        busy={removing}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && void remove(deleting)}
      />
    </div>
  );
}

// One file: its icon, name, details and description, and what can be done with it: icons on a wide screen, ⋯ on a
// narrow one. The description is edited in the row.
export function FileRow({
  file,
  onView,
  onUse,
  onDelete,
  onSave,
  onMove,
  onRename,
  assistantName,
}: {
  file: FileView;
  onView: () => void;
  onUse: () => void;
  onDelete: () => void;
  // Saves the description; a refusal throws with the server's words.
  onSave: (description: string) => Promise<void>;
  onMove: () => void;
  onRename: () => void;
  // Whose description it may be: "Written by {{name}}".
  assistantName?: string;
}) {
  const { t } = useTranslation();
  const { name } = file;
  // The description being written, or null when it is not being edited.
  const [editing, setEditing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const download = () => {
    const link = document.createElement('a');
    link.href = downloadAddress(file.id);
    link.download = name;
    link.click();
  };
  const edit = () => {
    setError(null);
    setEditing(file.description ?? '');
  };
  const save = async () => {
    if (editing === null) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(editing.trim());
      setEditing(null);
    } catch (cause) {
      // What was typed stays, with the reason.
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  };
  return (
    <li className="file-row">
      <span className="file-tile">
        <FileThumb file={file} size={20} />
      </span>
      <div className="file-row-text">
        {file.kind === 'pdf' ? (
          <a
            className="file-row-name"
            href={viewAddress(file.id)}
            {...NEW_TAB}
            aria-label={t('files.openPdf', { name })}
          >
            <bdi>{name}</bdi>
          </a>
        ) : (
          <button type="button" className="file-row-name" onClick={onView}>
            <bdi>{name}</bdi>
          </button>
        )}
        <span className="supporting">
          <FileMeta file={file} />
        </span>
        {editing !== null ? (
          <DescriptionEditor
            name={name}
            text={editing}
            error={error}
            busy={saving}
            onChange={setEditing}
            onSave={() => void save()}
            onCancel={() => {
              setEditing(null);
              setError(null);
            }}
          />
        ) : file.description ? (
          <p className="file-description">
            <span className="file-description-text" dir="auto">
              {file.description}
            </span>
            {file.descriptionBy === 'assistant' && (
              <span className="file-description-by">
                {assistantName ? t('files.writtenBy', { name: assistantName }) : t('files.writtenByAssistant')}
              </span>
            )}
          </p>
        ) : (
          <div className="row">
            <Button variant="tonal" onClick={edit}>
              <Pencil size={16} aria-hidden="true" />
              {t('files.addDescription')}
            </Button>
          </div>
        )}
      </div>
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
        {file.kind === 'pdf' ? (
          <a
            className="icon-button"
            href={viewAddress(file.id)}
            {...NEW_TAB}
            aria-label={t('files.openPdf', { name })}
            title={t('files.openPdf', { name })}
          >
            <Eye size={18} aria-hidden="true" />
          </a>
        ) : (
          <button
            type="button"
            className="icon-button"
            aria-label={t('files.viewNamed', { name })}
            title={t('files.viewNamed', { name })}
            onClick={onView}
          >
            <Eye size={18} aria-hidden="true" />
          </button>
        )}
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
          aria-label={t('files.editDescriptionOf', { name })}
          title={t('files.editDescriptionOf', { name })}
          onClick={edit}
        >
          <Pencil size={18} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={t('files.moveNamed', { name })}
          title={t('files.moveNamed', { name })}
          onClick={onMove}
        >
          <FolderInput size={18} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={t('files.renameNamed', { name })}
          title={t('files.renameNamed', { name })}
          onClick={onRename}
        >
          <TextCursorInput size={18} aria-hidden="true" />
        </button>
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
            { label: t('files.view'), onSelect: file.kind === 'pdf' ? () => openView(file.id) : onView },
            { label: t('files.download'), onSelect: download },
            { label: t('files.editDescription'), onSelect: edit },
            { label: t('files.move'), onSelect: onMove },
            { label: t('files.rename'), onSelect: onRename },
            { label: t('common.delete'), danger: true, onSelect: onDelete },
          ]}
        />
      </span>
    </li>
  );
}

// A file's description, being written: at most FILE_DESCRIPTION_MAX characters; empty clears it.
export function DescriptionEditor({
  name,
  text,
  error,
  busy,
  onChange,
  onSave,
  onCancel,
}: {
  name: string;
  text: string;
  error: string | null;
  busy: boolean;
  onChange: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const used = [...text.trim()].length;
  return (
    <form
      className="file-description-editor stack-8"
      aria-label={t('files.editDescriptionOf', { name })}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <Field
        label={t('files.description')}
        hint={t('files.descriptionHint', { used, max: FILE_DESCRIPTION_MAX })}
        error={error}
      >
        {(props) => (
          <textarea
            {...props}
            className="textarea"
            rows={3}
            dir="auto"
            value={text}
            readOnly={busy}
            aria-invalid={used > FILE_DESCRIPTION_MAX || Boolean(error) || undefined}
            onChange={(event) => onChange(event.target.value)}
          />
        )}
      </Field>
      <div className="row">
        <Button type="submit" variant="primary" busy={busy} disabled={used > FILE_DESCRIPTION_MAX}>
          {t('common.save')}
        </Button>
        <button type="button" className="button quiet" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

// The details of a file: its folder, size, when it was added, and when the assistant last used it.
function FileMeta({ file }: { file: FileView }) {
  const { t } = useTranslation();
  const values = {
    // A PDF's pages follow its size.
    size: file.pages
      ? t('files.sizePages', { size: formatBytes(file.size), count: file.pages })
      : formatBytes(file.size),
    date: formatDate(file.createdAt, { dateStyle: 'medium' }),
    used: file.lastUsedAt ? formatDate(file.lastUsedAt, { dateStyle: 'medium' }) : '',
    folder: file.folder ?? '',
  };
  const key = file.folder
    ? file.lastUsedAt
      ? 'files.metaFolderUsed'
      : 'files.metaFolder'
    : file.lastUsedAt
      ? 'files.metaUsed'
      : 'files.meta';
  return <Trans i18nKey={key} values={values} components={{ folder: <bdi /> }} />;
}

// The folder chips above the list: All, then each folder with how many files it holds. They only filter the list.
export function FolderChips({
  folders,
  total,
  chosen,
  onChoose,
}: {
  folders: { name: string; count: number }[];
  total: number;
  chosen: string | null;
  onChoose: (folder: string | null) => void;
}) {
  const { t } = useTranslation();
  const chip = (folder: string | null, label: string, count: number) => {
    const on = chosen === folder;
    return (
      <button
        key={folder ?? ''}
        type="button"
        className={`folder-chip ${on ? 'on' : ''}`}
        aria-pressed={on}
        title={label}
        onClick={() => onChoose(folder)}
      >
        {on ? (
          <Check size={16} className="folder-chip-icon" aria-hidden="true" />
        ) : (
          folder !== null && <Folder size={16} className="folder-chip-icon" aria-hidden="true" />
        )}
        <bdi className="folder-chip-name">{label}</bdi>
        <span className="folder-chip-count">{t('files.folderCount', { count })}</span>
      </button>
    );
  };
  return (
    <fieldset className="folder-chips plain-fieldset">
      <legend className="visually-hidden">{t('files.folders')}</legend>
      {chip(null, t('files.allFiles'), total)}
      {folders.map((folder) => chip(folder.name, folder.name, folder.count))}
    </fieldset>
  );
}

// Moves a file: to a folder it has, out of its folder, or to a new folder. Tapping a choice moves it at once; a refusal
// keeps the dialog open with the server's words.
export function MoveDialog({
  file,
  folders,
  onClose,
  onMove,
}: {
  file: FileView | null;
  folders: { name: string; count: number }[];
  onClose: () => void;
  onMove: (file: FileView, folder: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={file !== null} title={t('files.moveTitle')} onClose={onClose}>
      {file && <MoveForm key={file.id} file={file} folders={folders} onMove={onMove} />}
    </Dialog>
  );
}

// A folder's name as the person may write it: not empty, at most FILE_FOLDER_MAX characters, without / \ or a line
// break. The server says the same, in its own words.
export const folderNameFits = (name: string) => {
  const trimmed = name.trim();
  return trimmed !== '' && [...trimmed].length <= FILE_FOLDER_MAX && !/[/\\\n\r]/.test(trimmed);
};

export function MoveForm({
  file,
  folders,
  onMove,
  initial,
}: {
  file: FileView;
  folders: { name: string; count: number }[];
  onMove: (file: FileView, folder: string) => Promise<void>;
  // For a test: the state after a refusal, or while a move is on its way.
  initial?: { name?: string; error?: string | null; busy?: string | null };
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial?.name ?? '');
  // The folder that the file is on its way to ('' for no folder).
  const [busy, setBusy] = useState<string | null>(initial?.busy ?? null);
  const [error, setError] = useState<string | null>(initial?.error ?? null);
  const current = file.folder ?? '';
  const move = async (to: string) => {
    if (busy !== null || to === current) return;
    setBusy(to);
    setError(null);
    try {
      await onMove(file, to);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };
  const fresh = name.trim();
  const choices = [
    { value: '', label: t('files.noFolder'), count: null as number | null },
    ...folders.map((folder) => ({ value: folder.name, label: folder.name, count: folder.count })),
  ];
  return (
    <div className="stack">
      <p className="supporting dialog-subject">
        <bdi>{file.name}</bdi>
      </p>
      <ul className="folder-options">
        {choices.map((choice) => {
          const here = choice.value === current;
          const Icon = choice.value === '' ? FolderMinus : Folder;
          return (
            <li key={choice.value === '' ? '\n' : choice.value}>
              <button
                type="button"
                className={`folder-option ${here ? 'current' : ''}`}
                aria-current={here || undefined}
                aria-busy={busy === choice.value || undefined}
                disabled={busy !== null && busy !== choice.value}
                onClick={() => void move(choice.value)}
              >
                <Icon size={18} className="file-icon" aria-hidden="true" />
                <span className="folder-option-text">
                  <bdi className="file-name">{choice.label}</bdi>
                  {choice.count !== null && (
                    <span className="supporting">{t('files.folderCount', { count: choice.count })}</span>
                  )}
                </span>
                {busy === choice.value ? (
                  <Loader2 size={18} className="spinner" aria-hidden="true" />
                ) : (
                  here && (
                    <>
                      <Check size={18} aria-hidden="true" />
                      <span className="visually-hidden">{t('files.currentFolder')}</span>
                    </>
                  )
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <form
        className="stack-8 folder-new"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (folderNameFits(fresh)) void move(fresh);
        }}
      >
        <Field label={t('files.newFolder')} hint={t('files.folderHint', { max: FILE_FOLDER_MAX })}>
          {(props) => (
            <input
              {...props}
              className="input"
              dir="auto"
              value={name}
              aria-invalid={(name !== '' && !folderNameFits(name)) || undefined}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <div className="row">
          <Button
            type="submit"
            variant="primary"
            busy={busy !== null && busy === fresh && fresh !== ''}
            disabled={!folderNameFits(name) || (busy !== null && busy !== fresh)}
          >
            {t('files.createAndMove')}
          </Button>
        </div>
      </form>
    </div>
  );
}

// Renames a file: the name it shows in Files, in the chat and to the assistant. A refusal shows the server's words.
export function RenameDialog({
  file,
  onClose,
  onRename,
}: {
  file: FileView | null;
  onClose: () => void;
  onRename: (file: FileView, name: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={file !== null} title={t('files.renameTitle')} onClose={onClose}>
      {file && <RenameForm key={file.id} file={file} onClose={onClose} onRename={onRename} />}
    </Dialog>
  );
}

export function RenameForm({
  file,
  onClose,
  onRename,
  initial,
}: {
  file: FileView;
  onClose: () => void;
  onRename: (file: FileView, name: string) => Promise<void>;
  initial?: { name: string; error: string | null };
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial?.name ?? file.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initial?.error ?? null);
  const to = name.trim();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onRename(file, to);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="stack" onSubmit={submit} noValidate>
      <p className="supporting dialog-subject">
        <bdi>{file.name}</bdi>
      </p>
      <Field label={t('files.name')} error={error}>
        {(props) => (
          <input
            {...props}
            className="input"
            dir="auto"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </Field>
      <div className="row spread">
        <button type="button" className="button quiet" onClick={onClose}>
          {t('common.cancel')}
        </button>
        <Button type="submit" variant="primary" busy={busy} disabled={to === '' || to === file.name}>
          {t('files.renameConfirm')}
        </Button>
      </div>
    </form>
  );
}

// Whether an event of the stream says that an assistant's files changed, as when it wrote a description.
export const filesChanged = (event: ChatEvent, assistantId: string) =>
  event.type === 'notices' && event.assistantId === assistantId && event.files === true;

// Whether the assistant describes new files, and the names of the models it sends to: one for text, one for pictures
// and scans (null when none can).
export type Describing = DescribingView;

// The line above the list: with the models' names once known, without them before (or when they could not be read),
// as long as the assistant describes; null when it does not.
export function describingNotice(
  describing: Describing | undefined,
  describeFiles: boolean | undefined,
): { text: string | null; pictures: string | null } | null {
  if (describing) return describing.on ? { text: describing.text, pictures: describing.pictures } : null;
  return describeFiles === false ? null : { text: null, pictures: null };
}

// Above the list, while the assistant describes new files: what it sends, to which models, and where to turn it off.
export function DescribingLine({
  assistantId,
  name,
  text,
  pictures,
}: {
  assistantId: string;
  name: string;
  text: string | null;
  pictures: string | null;
}) {
  const settings = <Link to={`/settings/assistant/${assistantId}/profile`} />;
  const model = text ?? pictures;
  return (
    <p className="supporting">
      {text && pictures && pictures !== text ? (
        <Trans i18nKey="files.describingToBoth" values={{ name, text, pictures }} components={{ settings }} />
      ) : model ? (
        <Trans i18nKey="files.describingTo" values={{ name, model }} components={{ settings }} />
      ) : (
        <Trans i18nKey="files.describing" values={{ name }} components={{ settings }} />
      )}
    </p>
  );
}
