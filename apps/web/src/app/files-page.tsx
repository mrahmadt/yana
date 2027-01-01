import {
  type AssistantDetail,
  type AssistantView,
  type ChatEvent,
  type DescribingView,
  FILE_DESCRIPTION_MAX,
  FILE_FOLDER_MAX,
  type FileView,
  type GroupView,
  isUnreadable,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Folder,
  FolderMinus,
  FolderOpen,
  Loader2,
  Monitor,
  Upload,
} from 'lucide-react';
import { type FormEvent, useContext, useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { api, errorText } from '../api';
import { runLimited } from '../chat/drafts';
import { listenToChats } from '../chat/events';
import { OpenScreen } from '../chat/needs-you-card';
import { fileRemoved } from '../chat/removed-files';
import { FilterChips } from '../components/filter-chips';
import { Loading } from '../components/loading';
import { ConfirmDialog, Dialog, RowMenu } from '../components/overlay';
import { PageHead } from '../components/page-head';
import { LoadProblem, PageState } from '../components/page-state';
import { Button, Field, Notice } from '../components/ui';
import { ComputerNeeded } from '../files/computer-needed';
import { DropHint, useFileDrop } from '../files/drop';
import {
  attachState,
  FilePreview,
  type FileRef,
  FileThumb,
  NEW_TAB,
  needsComputer,
  openView,
  uploadFile,
  viewAddress,
} from '../files/files';
import { downloadFile, useShare } from '../files/share';
import { DeleteFileBody, FileVersionsLine } from '../files/versions';
import { formatBytes, formatDate } from '../i18n/format';
import { useAssistants, useGroups } from './data';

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
  const queryClient = useQueryClient();
  const assistant = useQuery({
    queryKey: ['assistant', ownId],
    queryFn: () => api<AssistantDetail>('GET', `/api/assistants/${ownId}`),
    enabled: !groupId,
  });
  const groups = useGroups(groupId ? spaceId : undefined);
  const group = groups.data?.find((each) => each.id === groupId);
  const assistants = useAssistants(groupId ? spaceId : undefined);
  const files = useQuery({
    queryKey: ['files', assistantId],
    queryFn: () => api<FileView[]>('GET', `${base}/files`),
  });
  // In a group, one of its assistants describes new files: the page says which. An assistant's own settings say it for
  // its files.
  const describer = useQuery({
    queryKey: ['describing', assistantId],
    queryFn: () => api<DescribingView>('GET', `${base}/describing`),
    enabled: !!groupId,
  });
  const by = groupId && describer.data?.on ? describer.data.assistant : undefined;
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
  // An assistant with a computer that is on; a group has none.
  const openComputer = useContext(OpenScreen);
  const picker = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  // Why some of the files picked were not uploaded, one line each.
  const [refused, setRefused] = useState<{ name: string; reason: string; computerOff: boolean }[]>([]);
  // The computer was turned on for a file that was refused: the page says to add it again.
  const [computerOn, setComputerOn] = useState(false);
  // The folder chip chosen; null shows every file.
  const [folder, setFolder] = useState<string | null>(null);
  const chat = groupId ? `/s/${spaceId}/g/${groupId}` : `/s/${spaceId}/a/${assistantId}`;
  const drop = useFileDrop((dropped, folders) => void upload(dropped, folders), uploading);

  if ((groupId ? groups.isPending : assistant.isPending) || files.isPending)
    return <Loading shape="rows" label={t('files.loading')} page />;
  const owner = groupId ? group : assistant.data;
  if (!owner || !files.data)
    return (
      <LoadProblem
        error={assistant.error ?? groups.error ?? files.error}
        title={t('files.loadFailed')}
        gone={t(groupId ? 'groups.gone' : 'pages.assistantGone')}
        whole
        busy={files.isFetching || assistant.isFetching || groups.isFetching}
        onRetry={() => void Promise.all([files.refetch(), groupId ? groups.refetch() : assistant.refetch()])}
      />
    );
  const name = owner.name;
  const folders = foldersOf(files.data);
  // A folder that emptied is no longer a choice.
  const shownFolder = folder !== null && folders.some((item) => item.name === folder) ? folder : null;
  const shown = inFolder(files.data, shownFolder);

  // Files picked or dropped are uploaded one request each, three at a time. A dropped folder is refused.
  async function upload(picked: File[], folders: string[] = []) {
    if (picked.length + folders.length === 0) return;
    setUploading(true);
    setRefused([]);
    setComputerOn(false);
    const failed: typeof refused = folders.map((name) => ({
      name,
      reason: t('files.noFolders'),
      computerOff: false,
    }));
    await runLimited(
      picked.map((file) => async () => {
        try {
          await uploadFile(groupId ? { groupId } : assistantId, file, 'files');
        } catch (cause) {
          failed.push({ name: file.name, reason: errorText(cause), computerOff: needsComputer(cause) });
        }
      }),
    );
    setRefused(failed);
    setUploading(false);
    await queryClient.invalidateQueries({ queryKey: FILES });
  }

  // Its assistant can open the files that Yana cannot read; in a group, one of its assistants can.
  const computer = group ? withComputer(group, assistants.data) : openComputer !== null;
  const whose = { id: assistantId, name, group: groupId !== '', computer, chat };

  return (
    <div className="files-page" {...drop.zone}>
      {drop.over && <DropHint text={t('files.dropToUpload')} />}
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
        {openComputer && !groupId && (
          <div className="card row-card">
            <button type="button" className="row-card-row" onClick={() => openComputer(undefined, 'files')}>
              <Monitor size={18} aria-hidden="true" />
              <span className="grow">{t('files.onComputer', { name })}</span>
              <ChevronRight size={18} className="flip-rtl" aria-hidden="true" />
            </button>
          </div>
        )}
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
        {(computerOn || refused.some((item) => item.computerOff)) && (
          <ComputerNeeded
            assistantId={assistantId}
            name={name}
            on={computerOn}
            onTurnedOn={() => {
              setRefused((list) => list.filter((item) => !item.computerOff));
              setComputerOn(true);
            }}
          />
        )}
        {folders.length > 0 && (
          <FolderChips folders={folders} total={files.data.length} chosen={shownFolder} onChoose={setFolder} />
        )}
        {files.data.length === 0 ? (
          <PageState
            icon={FolderOpen}
            title={t('files.empty')}
            text={groupId ? t('files.groupEmptyText') : t('files.emptyText', { name })}
          >
            <Button disabled={uploading} onClick={() => picker.current?.click()}>
              <Upload size={16} aria-hidden="true" />
              {t('files.uploadOne')}
            </Button>
          </PageState>
        ) : (
          <FileTiles files={shown} listKey={['files', assistantId]} ownerOf={() => whose} foldersOf={() => folders} />
        )}
        {by && (
          <p className="supporting">
            <Trans
              i18nKey="files.groupDescribing"
              values={{ name: by.name }}
              components={{ settings: <Link to={`/settings/assistant/${by.id}/profile`} /> }}
            />
          </p>
        )}
      </div>
    </div>
  );
}

// Every list of files is read under this key.
export const FILES = ['files'];

// Whether an assistant of the group has its computer on.
export const withComputer = (group: GroupView, assistants: AssistantView[] | undefined) =>
  assistants?.some((each) => each.computerOn && group.members.includes(each.id)) === true;

// Whose a file is: an assistant or a group (`computer`: with one that is on), and the address of its chat.
export type WhoseFile = { id: string; name: string; group: boolean; computer: boolean; chat: string };

// The tiles of a list of files, and the dialogs that their menus open. `named`: each tile says whose it is.
export function FileTiles<Item extends FileView>({
  files,
  listKey,
  ownerOf,
  foldersOf,
  named = false,
}: {
  files: Item[];
  // The key under which the list was read.
  listKey: string[];
  ownerOf: (file: Item) => WhoseFile;
  // The folders that a file can be moved to: those of its owner.
  foldersOf: (file: Item) => { name: string; count: number }[];
  named?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [moving, setMoving] = useState<Item | null>(null);
  const [describing, setDescribing] = useState<Item | null>(null);
  const [renaming, setRenaming] = useState<Item | null>(null);
  const [previewing, setPreviewing] = useState<{ file: FileRef; whose: WhoseFile } | null>(null);
  const [deleting, setDeleting] = useState<Item | null>(null);
  const [removing, setRemoving] = useState(false);
  const { canShare, share, shareDialog } = useShare();
  const reload = () => queryClient.invalidateQueries({ queryKey: FILES });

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
    queryClient.setQueryData<Item[]>(listKey, (list) =>
      list?.map((item) => (item.id === saved.id ? { ...item, ...saved } : item)),
    );
    void reload();
  };

  const sendToChat = (whose: WhoseFile, file: FileRef) => navigate(whose.chat, { state: attachState(whose.id, file) });
  const describedBy = describing && ownerOf(describing);
  const deletedFrom = deleting && ownerOf(deleting);

  return (
    <>
      {error && <Notice tone="error">{error}</Notice>}
      {files.length > 0 && (
        <ul className="file-tiles">
          {files.map((file) => {
            const whose = ownerOf(file);
            return (
              <FileTile
                key={file.id}
                file={file}
                whose={named ? whose : undefined}
                computer={whose.computer}
                opener={whose.computer && !whose.group ? whose.name : null}
                onView={() => setPreviewing({ file, whose })}
                onUse={() => sendToChat(whose, file)}
                onShare={canShare(file) ? () => share(file) : undefined}
                onDelete={() => setDeleting(file)}
                onDescribe={() => setDescribing(file)}
                onMove={() => setMoving(file)}
                onRename={() => setRenaming(file)}
              />
            );
          })}
        </ul>
      )}
      <DescribeDialog
        file={describing}
        assistantName={describedBy && !describedBy.group ? describedBy.name : undefined}
        onClose={() => setDescribing(null)}
        onView={(file) => {
          setDescribing(null);
          if (describedBy) setPreviewing({ file, whose: describedBy });
        }}
        onSave={async (file, description) => {
          await change(file, { description });
          setDescribing(null);
        }}
      />
      <MoveDialog
        file={moving}
        folders={moving ? foldersOf(moving) : []}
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
      <FilePreview
        file={previewing?.file ?? null}
        onClose={() => setPreviewing(null)}
        onUse={(file) => previewing && sendToChat(previewing.whose, file)}
        computer={previewing?.whose.computer}
      />
      {shareDialog}
      <ConfirmDialog
        open={deleting !== null}
        title={t('files.deleteTitle', { name: deleting?.name ?? '' })}
        body={
          <DeleteFileBody
            assistantName={deletedFrom && !deletedFrom.group ? deletedFrom.name : undefined}
            changed={deleting?.changed}
            computer={deletedFrom?.computer}
          />
        }
        confirmLabel={t('files.deleteConfirm')}
        busy={removing}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && void remove(deleting)}
      />
    </>
  );
}

// One file: its picture, name, details and description. The whole tile opens the file; the rest is in its ⋯ menu.
export function FileTile({
  file,
  whose,
  computer = false,
  opener = null,
  onView,
  onUse,
  onShare,
  onDelete,
  onDescribe,
  onMove,
  onRename,
}: {
  file: FileView;
  // Whose it is, when the tile says so.
  whose?: WhoseFile;
  // Whether what Yana cannot read can be opened on a computer, and the name of the one assistant that does it.
  computer?: boolean;
  opener?: string | null;
  onView: () => void;
  onUse: () => void;
  // Left out where this browser cannot share the file.
  onShare?: () => void;
  onDelete: () => void;
  onDescribe: () => void;
  onMove: () => void;
  onRename: () => void;
}) {
  const { t } = useTranslation();
  const { name } = file;
  const unreadable = isUnreadable(file.kind);
  const ending = /\.([^.\s]{1,5})$/.exec(name)?.[1];
  return (
    <li className="file-tile">
      <span className="file-tile-picture" aria-hidden="true">
        <FileThumb file={file} size={32} />
        {ending && <span className="file-tile-ending">{ending}</span>}
      </span>
      <div className="file-tile-text">
        {file.kind === 'pdf' ? (
          <a
            className="file-tile-name"
            href={viewAddress(file.id, file.version)}
            {...NEW_TAB}
            aria-label={t('files.openPdf', { name })}
            title={name}
          >
            <bdi>{name}</bdi>
          </a>
        ) : (
          <button type="button" className="file-tile-name" title={name} onClick={onView}>
            <bdi>{name}</bdi>
          </button>
        )}
        <span className="supporting">
          <FileMeta file={file} short />
        </span>
        {whose && (
          <Link
            to={whose.chat}
            className="file-tile-owner"
            // The name alone sets its direction, and with it the end that is cut.
            dir={whose.group ? undefined : 'auto'}
            title={t('files.openChat', { name: whose.name })}
          >
            {whose.group ? (
              <Trans i18nKey="files.ofGroup" values={{ name: whose.name }} components={{ name: <bdi /> }} />
            ) : (
              whose.name
            )}
          </Link>
        )}
        {file.description && (
          <p className="file-tile-description" dir="auto">
            {file.description}
          </p>
        )}
        {unreadable && opener && !file.description && (
          <p className="file-tile-description">
            <Trans i18nKey="files.onlyOnComputer" values={{ name: opener }} components={{ name: <bdi /> }} />
          </p>
        )}
      </div>
      <RowMenu
        label={t('files.moreActions', { name })}
        items={[
          // One that Yana cannot read goes only to an assistant that can open it on its computer.
          ...(unreadable && !computer ? [] : [{ label: t('files.useInChat'), onSelect: onUse }]),
          ...(onShare ? [{ label: t('files.share'), onSelect: onShare }] : []),
          { label: t('files.view'), onSelect: file.kind === 'pdf' ? () => openView(file.id, file.version) : onView },
          { label: t('files.download'), onSelect: () => downloadFile(file) },
          { label: t('files.describe'), onSelect: onDescribe },
          { label: t('files.move'), onSelect: onMove },
          { label: t('files.rename'), onSelect: onRename },
          { label: t('common.delete'), danger: true, onSelect: onDelete },
        ]}
      />
    </li>
  );
}

// A file's details, with its description to write or change.
export function DescribeDialog({
  file,
  assistantName,
  onClose,
  onView,
  onSave,
}: {
  file: FileView | null;
  // Whose description it may be: "Written by {{name}}". Left out in a group, where it may be any of its assistants.
  assistantName?: string;
  onClose: () => void;
  // Opens the preview of one of its versions.
  onView?: (file: FileRef) => void;
  // Saves the description; a refusal throws with the server's words.
  onSave: (file: FileView, description: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={file !== null} title={t('files.describeTitle')} onClose={onClose}>
      {file && (
        <>
          <DescribeForm key={file.id} file={file} assistantName={assistantName} onClose={onClose} onSave={onSave} />
          {onView && file.changed && <FileVersionsLine file={file} onView={onView} />}
        </>
      )}
    </Dialog>
  );
}

export function DescribeForm({
  file,
  assistantName,
  onClose,
  onSave,
}: {
  file: FileView;
  assistantName?: string;
  onClose: () => void;
  onSave: (file: FileView, description: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(file.description ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave(file, text.trim());
    } catch (cause) {
      // What was typed stays, with the reason.
      setError(errorText(cause));
      setSaving(false);
    }
  };
  return (
    <>
      <div className="tight">
        <bdi className="file-name-whole">{file.name}</bdi>
        <span className="supporting">
          <FileMeta file={file} />
        </span>
      </div>
      <DescriptionEditor
        name={file.name}
        text={text}
        error={error}
        busy={saving}
        by={
          file.description && file.descriptionBy === 'assistant'
            ? assistantName
              ? t('files.writtenBy', { name: assistantName })
              : t('files.writtenByAssistant')
            : undefined
        }
        onChange={setText}
        onSave={() => void save()}
        onCancel={onClose}
      />
    </>
  );
}

// A file's description, being written: at most FILE_DESCRIPTION_MAX characters; empty clears it.
export function DescriptionEditor({
  name,
  text,
  error,
  busy,
  by,
  onChange,
  onSave,
  onCancel,
}: {
  name: string;
  text: string;
  error: string | null;
  busy: boolean;
  // Who wrote it, when that was not the person.
  by?: string;
  onChange: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const used = [...text.trim()].length;
  return (
    <form
      className="stack-8"
      aria-label={t('files.editDescriptionOf', { name })}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <Field
        label={t('files.description')}
        hint={
          <>
            {by && (
              <>
                <bdi>{by}</bdi>
                {' · '}
              </>
            )}
            {t('files.descriptionHint', { used, max: FILE_DESCRIPTION_MAX })}
          </>
        }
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
      <div className="row spread">
        <Button variant="quiet" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="primary" busy={busy} disabled={used > FILE_DESCRIPTION_MAX}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}

// The details of a file: its folder, size, when it was added, and when the assistant last used it (not in `short`).
function FileMeta({ file, short = false }: { file: FileView; short?: boolean }) {
  const { t } = useTranslation();
  const values = {
    // A PDF's pages follow its size.
    size: file.pages
      ? t('files.sizePages', { size: formatBytes(file.size), count: file.pages })
      : formatBytes(file.size),
    date: formatDate(
      file.createdAt,
      short && new Date(file.createdAt).getFullYear() === new Date().getFullYear()
        ? { month: 'short', day: 'numeric' }
        : { dateStyle: 'medium' },
    ),
    used: file.lastUsedAt ? formatDate(file.lastUsedAt, { dateStyle: 'medium' }) : '',
    folder: file.folder ?? '',
  };
  const withUse = !short && file.lastUsedAt;
  const key = file.folder
    ? withUse
      ? 'files.metaFolderUsed'
      : 'files.metaFolder'
    : withUse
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
  const chip = (folder: string | null, label: string, count: number) => ({
    id: folder,
    label,
    count,
    countWords: t('files.folderCount', { count }),
    icon: folder !== null && <Folder size={16} className="filter-chip-icon" aria-hidden="true" />,
  });
  return (
    <FilterChips
      label={t('files.folders')}
      chips={[chip(null, t('files.allFiles'), total), ...folders.map((item) => chip(item.name, item.name, item.count))]}
      chosen={chosen}
      onChoose={onChoose}
    />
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
