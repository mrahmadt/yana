import {
  type ComputerFile,
  type ComputerFileSaved,
  type ComputerFiles,
  type ComputerView,
  type FileKind,
  SAVED_MAX_BYTES,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Download, FolderOpen, Loader2, RotateCw, Save } from 'lucide-react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { RowMenu } from '../components/overlay';
import { LoadProblem, PageState } from '../components/page-state';
import { Button, Notice } from '../components/ui';
import { FileIcon } from '../files/files';
import { formatBytes, formatDate } from '../i18n/format';

// The icon of a file that Yana has not read, by the ending of its name.
const ENDINGS: [FileKind, RegExp][] = [
  ['image', /\.(png|jpe?g|webp|gif|heic|svg|avif|bmp|tiff?)$/i],
  ['pdf', /\.pdf$/i],
  ['video', /\.(mp4|mov|webm|mkv|avi)$/i],
  ['csv', /\.(csv|tsv)$/i],
  ['excel', /\.(xlsx?|ods)$/i],
  ['powerpoint', /\.(pptx?|odp)$/i],
  ['word', /\.(docx?|odt)$/i],
  ['markdown', /\.md$/i],
  ['code', /\.(js|ts|tsx|jsx|py|sh|json|html|css|ya?ml|xml|sql|go|rs|java|c|cpp|rb|php)$/i],
  ['text', /\.(txt|log)$/i],
];
const kindOf = (name: string) => ENDINGS.find(([, ending]) => ending.test(name))?.[0] ?? 'other';

// A path in the computer as its file's name and the folder it is in: in the assistant's home, or in the folder that the
// space's assistants share.
export function placeOf(path: string): { name: string; shared: boolean; folder: string } {
  const at = path.lastIndexOf('/');
  const shared = path.startsWith('/shared/');
  return { name: path.slice(at + 1), shared, folder: path.slice(shared ? 7 : 10, at) };
}

type Kept = 'saving' | ComputerFileSaved | { problem: string };

// The newest files on the assistant's computer, for the person to download or keep in Files without asking the
// assistant. Reading them starts a sleeping computer.
export function ComputerFilesView({ assistant }: { assistant: { id: string; name: string } }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const base = `/api/assistants/${assistant.id}/computer`;
  const [starting, setStarting] = useState(false);
  const [kept, setKept] = useState<Record<string, Kept>>({});
  const list = useQuery({
    queryKey: ['computer-files', assistant.id],
    queryFn: async () => {
      const now = await api<ComputerView>('GET', base).catch(() => null);
      setStarting(Boolean(now && now.state !== 'ready'));
      return api<ComputerFiles>('GET', `${base}/files`);
    },
    // Read each time the view opens, and at Refresh; not by itself, as it starts the computer.
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const save = async (file: ComputerFile) => {
    const set = (now: Kept) => setKept((all) => ({ ...all, [file.path]: now }));
    set('saving');
    try {
      set(await api<ComputerFileSaved>('POST', `${base}/files/save`, { path: file.path }));
      void queryClient.invalidateQueries({ queryKey: ['files', assistant.id] });
    } catch (cause) {
      set({ problem: errorText(cause) });
    }
  };

  if (list.isPending)
    return <Loading shape="rows" label={t(starting ? 'screen.starting' : 'computerFiles.loading')} page />;
  if (!list.data || (list.isError && list.data.files.length === 0))
    return (
      <LoadProblem
        error={list.error}
        title={t('computerFiles.failed')}
        busy={list.isFetching}
        onRetry={() => void list.refetch()}
      />
    );
  const refresh = (
    <Button busy={list.isFetching} onClick={() => void list.refetch()}>
      {!list.isFetching && <RotateCw size={16} aria-hidden="true" />}
      {t('computerFiles.refresh')}
    </Button>
  );
  if (list.data.files.length === 0)
    return (
      <PageState
        icon={FolderOpen}
        title={t('computerFiles.empty')}
        text={t('computerFiles.emptyText', { name: assistant.name })}
      >
        {refresh}
      </PageState>
    );
  return (
    <div className="stack">
      {list.isError && <Notice tone="error">{errorText(list.error)}</Notice>}
      <div className="computer-files-head">
        <p className="supporting">
          {t(list.data.partial ? 'computerFiles.partial' : 'computerFiles.intro', { name: assistant.name })}
        </p>
        {refresh}
      </div>
      <ul className="card row-card">
        {list.data.files.map((file) => (
          <Row
            key={file.path}
            file={file}
            address={`${base}/files/content?path=${encodeURIComponent(file.path)}`}
            // A file that changed since it was saved can be saved again.
            kept={kept[file.path]}
            onSave={() => void save(file)}
          />
        ))}
      </ul>
    </div>
  );
}

function Row({
  file,
  address,
  kept,
  onSave,
}: {
  file: ComputerFile;
  address: string;
  kept?: Kept;
  onSave: () => void;
}) {
  const { t } = useTranslation();
  const { name, shared, folder } = placeOf(file.path);
  const download = () => {
    const link = document.createElement('a');
    link.href = address;
    link.download = name;
    link.click();
  };
  return (
    <li className="computer-file">
      <FileIcon kind={kindOf(name)} size={20} />
      <div className="computer-file-text">
        <bdi>{name}</bdi>
        <span className="supporting">
          <Trans
            i18nKey={shared ? 'computerFiles.metaShared' : 'computerFiles.metaHome'}
            values={{
              folder,
              size: formatBytes(file.size),
              date: formatDate(new Date(file.changed), { dateStyle: 'medium', timeStyle: 'short' }),
            }}
            components={{ folder: <bdi /> }}
          />
        </span>
        <span className="computer-file-kept" role="status">
          {kept === 'saving' ? (
            <>
              <Loader2 size={14} className="spinner" aria-hidden="true" />
              {t('computerFiles.saving')}
            </>
          ) : kept && 'problem' in kept ? (
            <span className="field-error">{kept.problem}</span>
          ) : (
            kept && (
              <>
                <Check size={14} aria-hidden="true" />
                <Trans
                  i18nKey={kept.result === 'same' ? 'computerFiles.same' : 'computerFiles.saved'}
                  values={{ name: kept.name }}
                  components={{ name: <bdi /> }}
                />
              </>
            )
          )}
        </span>
      </div>
      <a
        className="button"
        href={address}
        download={name}
        aria-label={t('files.downloadNamed', { name })}
        title={t('files.downloadNamed', { name })}
      >
        <Download size={16} aria-hidden="true" />
        <span className="computer-file-words">{t('files.download')}</span>
      </a>
      <RowMenu
        label={t('files.moreActions', { name })}
        items={[
          {
            label: t('computerFiles.save'),
            icon: <Save size={16} aria-hidden="true" />,
            onSelect: onSave,
            ...(file.size > SAVED_MAX_BYTES
              ? { off: t('computerFiles.tooLarge') }
              : kept === 'saving' && { off: t('computerFiles.saving') }),
          },
          { label: t('files.download'), icon: <Download size={16} aria-hidden="true" />, onSelect: download },
        ]}
      />
    </li>
  );
}
