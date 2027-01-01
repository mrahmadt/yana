import {
  COMPUTER_OFF,
  type ComputerUse,
  FILE_MAX_BYTES,
  type FileKind,
  type FileText as FileTextView,
  type FileView,
  isOffice,
  type MessageFile,
  SAVED_MAX_BYTES,
} from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import {
  CircleAlert,
  Code,
  Download,
  File as FileOther,
  FileText,
  FileType,
  FileX,
  Film,
  Image as ImageIcon,
  Loader2,
  Maximize,
  MessageCircle,
  Minimize,
  Presentation,
  Share,
  Sheet,
  X,
} from 'lucide-react';
import { createContext, type ReactNode, useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { ApiError, aiOrStop, api } from '../api';
import { Markdown } from '../chat/markdown';
import { Loading } from '../components/loading';
import { Dialog, RowMenu } from '../components/overlay';
import { Button, Notice } from '../components/ui';
import { i18n } from '../i18n';
import { usePhone } from '../phone/bridge';
import { parseCsv, separatorOf } from './csv';
import { downloadFile, useShare } from './share';
import { FileVersionsLine, fileVersions } from './versions';

// A file as a card, a chip or a preview needs it.
// `version`: the content that it opens, the present one when it is left out; `was`: see `MessageFile`.
export type FileRef = { id: string; name: string; kind: FileKind; version?: number; was?: MessageFile['was'] };

// What a card opens: nothing once the file is deleted.
export const refOf = (file: MessageFile): FileRef | null => (file.id === null ? null : { ...file, id: file.id });

// The most rows of a CSV file that its preview shows.
export const PREVIEW_ROWS = 200;

// Router state that puts a file on the next message of an assistant's chat, or of a group's, by its id
// ("Use in chat").
export type AttachState = { attach: FileRef & { assistantId: string } };

export const attachState = (assistantId: string, file: FileRef): AttachState => ({
  attach: { assistantId, id: file.id, name: file.name, kind: file.kind },
});

// Adds a file to an assistant's Files, or to a group's (`groupId`), which every assistant of the group reads. A file
// larger than Yana reads is taken only where an assistant can open it on its computer: asked first, so that a large
// one is not sent to be refused.
// `from`: the Files page, or the message box, whose files are in Files, and described, only once their message is sent.
export async function uploadFile(
  owner: string | { groupId: string },
  file: File,
  from: 'files' | 'chat',
): Promise<FileView> {
  if (from === 'files') await aiOrStop();
  if (file.size > FILE_MAX_BYTES) {
    if (file.size > SAVED_MAX_BYTES) throw new ApiError(i18n.t('files.tooLargeForComputer'), 400);
    const base = typeof owner === 'string' ? `/api/assistants/${owner}` : `/api/groups/${owner.groupId}`;
    const { use } = await api<{ use: ComputerUse }>('GET', `${base}/computer-use`);
    if (use !== 'yes') throw new ApiError(i18n.t('files.tooLarge'), 400, use === 'off' ? COMPUTER_OFF : undefined);
  }
  const path =
    typeof owner === 'string'
      ? `/api/assistants/${owner}/files?from=${from}`
      : `/api/groups/${owner.groupId}/files?from=${from}`;
  return api<FileView>('POST', path, file, {
    'content-type': 'application/octet-stream',
    'x-file-name': encodeURIComponent(file.name),
  });
}

// Deletes a file that the message box no longer holds, unless it is in Files. One that could not be deleted now goes by
// itself after a week.
export const discardUnsent = (id: string): Promise<void> =>
  api<void>('DELETE', `/api/files/${id}/unsent`).catch(() => undefined);

// Whether a file was refused only because the assistant's computer is off.
export const needsComputer = (cause: unknown) => cause instanceof ApiError && cause.code === COMPUTER_OFF;

// Opens a file's preview from inside a chat: a file that a reply read or shared.
export const OpenFile = createContext<((file: FileRef) => void) | null>(null);

// Where a file's content is: of one of its versions, or of the present one.
const at = (id: string, what: string, version?: number) =>
  `/api/files/${id}/${what}${version === undefined ? '' : `?version=${version}`}`;
export const downloadAddress = (id: string, version?: number) => at(id, 'content', version);

// The pictures Yana takes, as a clipboard or a picker names their type. The server decides by the content in any case.
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

export const thumbnailAddress = (id: string, version?: number) => at(id, 'thumbnail', version);
export const sizedAddress = (id: string, version?: number) => at(id, 'sized', version);
// A video to play: the server gives it in the parts that the player asks for.
export const playAddress = (id: string, version?: number) => at(id, 'play', version);
// A PDF as itself, in the browser's own viewer: it opens in a new tab, with nothing of this page going along.
export const viewAddress = (id: string, version?: number) => at(id, 'view', version);
export const NEW_TAB = { target: '_blank', rel: 'noopener noreferrer' } as const;

// Opens a PDF in a new tab from where no link can be drawn, such as a menu item: through a link all the same.
export function openView(id: string, version?: number): void {
  const link = document.createElement('a');
  link.href = viewAddress(id, version);
  link.target = NEW_TAB.target;
  link.rel = NEW_TAB.rel;
  link.click();
}

// Whether a file shows a thumbnail: a picture, or a PDF's first page, unless loading it failed.
export const thumbOf = (file: { id: string | null; kind: FileKind }, failed: string | null = null) =>
  (file.kind === 'image' || file.kind === 'pdf') && file.id !== null && failed !== file.id;

// A file's sign: the thumbnail of a picture or of a PDF's first page, or the icon of its kind. A PDF without a
// thumbnail (the server has none) shows its icon.
export function FileThumb({ file, size = 18 }: { file: MessageFile; size?: number }) {
  // The file whose thumbnail could not be loaded.
  const [failed, setFailed] = useState<string | null>(null);
  if (thumbOf(file, failed) && file.id)
    return (
      <img
        className={file.kind === 'pdf' ? 'file-thumb file-thumb-page' : 'file-thumb'}
        src={thumbnailAddress(file.id, file.version)}
        alt={file.name}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(file.id)}
      />
    );
  return <FileIcon kind={file.kind} size={size} />;
}

export function FileIcon({ kind, size = 18 }: { kind: FileKind; size?: number }) {
  const Icon =
    kind === 'csv' || kind === 'excel'
      ? Sheet
      : kind === 'powerpoint'
        ? Presentation
        : kind === 'code'
          ? Code
          : kind === 'image'
            ? ImageIcon
            : kind === 'pdf'
              ? FileType
              : kind === 'video'
                ? Film
                : kind === 'other'
                  ? FileOther
                  : FileText;
  return <Icon size={size} className="file-icon" aria-hidden="true" />;
}

// What the card of a file says that has another content now.
const CARD_WAS = {
  earlier: 'files.versions.earlier',
  undone: 'files.versions.undone',
  gone: 'files.versions.gone',
} as const;

// The file of a person's message, above its bubble: its name, opening its preview. A deleted file stays as its name.
export function FileCard({ file, onOpen }: { file: MessageFile; onOpen?: () => void }) {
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
  const was = file.was && t(CARD_WAS[file.was]);
  const body = (
    <>
      <FileThumb file={file} />
      <span className="file-card-text">
        <bdi className="file-name">{file.name}</bdi>
        {was && <span className="supporting">{was}</span>}
      </span>
    </>
  );
  const label = (opens: string) => (was ? `${opens} · ${was}` : opens);
  if (file.kind === 'pdf')
    return (
      <a
        className="file-card"
        href={viewAddress(file.id, file.version)}
        {...NEW_TAB}
        aria-label={label(t('files.openPdf', { name: file.name }))}
      >
        {body}
      </a>
    );
  return (
    <button
      type="button"
      className="file-card"
      aria-label={label(t('files.preview', { name: file.name }))}
      onClick={onOpen}
    >
      {body}
    </button>
  );
}

// A picture that the assistant made, large in its reply; pressing it opens its preview, with Download. One that cannot
// be loaded, or that was changed since, shows as its card.
export function MadePicture({ file, onOpen }: { file: MessageFile; onOpen?: () => void }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  if (file.id === null || failed || file.was) return <FileCard file={file} onOpen={onOpen} />;
  return (
    <button
      type="button"
      className="made-picture"
      aria-label={t('files.preview', { name: file.name })}
      onClick={onOpen}
    >
      <img
        className="reply-picture"
        src={sizedAddress(file.id, file.version)}
        alt=""
        decoding="async"
        onError={() => setFailed(true)}
      />
    </button>
  );
}

// A video that the assistant made, in its message: the browser's own player, which plays only when it is pressed, and
// Download. One that cannot be loaded shows as its card.
export function MadeVideo({ file, onOpen }: { file: MessageFile; onOpen?: () => void }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  if (file.id === null || failed || file.was) return <FileCard file={file} onOpen={onOpen} />;
  return (
    <div className="made-video">
      <Player id={file.id} version={file.version} name={file.name} onError={() => setFailed(true)} />
      <a className="file-card" href={downloadAddress(file.id, file.version)} download={file.name}>
        <Download size={18} className="file-icon" aria-hidden="true" />
        <span>{t('files.downloadNamed', { name: file.name })}</span>
      </a>
    </div>
  );
}

function Player({ id, version, name, onError }: { id: string; version?: number; name: string; onError: () => void }) {
  return (
    // biome-ignore lint/a11y/useMediaCaption: the video is made on request, and no captions come with it.
    <video
      className="reply-picture"
      // The time makes Safari on an iPhone show the first picture, not an empty space.
      src={`${playAddress(id, version)}#t=0.001`}
      aria-label={name}
      controls
      playsInline
      preload="metadata"
      onError={onError}
    />
  );
}

// The files of a person's message, above its bubble, in order; several wrap.
export function MessageFiles({ files, onOpen }: { files: MessageFile[]; onOpen?: (file: FileRef) => void }) {
  if (files.length === 0) return null;
  return (
    <div className="message-files">
      {files.map((file, index) => (
        <FileCard
          // biome-ignore lint/suspicious/noArrayIndexKey: a message's files do not change order.
          key={index}
          file={file}
          onOpen={() => {
            const ref = refOf(file);
            if (ref) onOpen?.(ref);
          }}
        />
      ))}
    </div>
  );
}

// The file waiting to go with the next message. While it uploads it shows so; × takes it off the message.
export function AttachChip({
  name,
  kind,
  fileId = null,
  uploading,
  error = null,
  onRemove,
  onOpen,
}: {
  name: string;
  kind: FileKind | null;
  // The file once it is uploaded: a picture shows its thumbnail.
  fileId?: string | null;
  uploading: boolean;
  // Why the file was not added; × takes the chip away.
  error?: string | null;
  onRemove: () => void;
  // A ready file opens its preview; one uploading or refused has none.
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const open = onOpen && fileId && !uploading && !error ? onOpen : undefined;
  const body = (
    <>
      {uploading ? (
        <Loader2 size={16} className="spinner file-icon" aria-hidden="true" />
      ) : error ? (
        <CircleAlert size={16} className="file-icon" aria-hidden="true" />
      ) : (
        <FileThumb file={{ id: fileId, name, kind: kind ?? 'text' }} size={16} />
      )}
      <span className="attach-chip-text">
        <bdi className="file-name">{name}</bdi>
        {uploading && <span className="supporting">{t('files.uploading')}</span>}
        {error && (
          <span className="attach-chip-error" role="alert">
            {error}
          </span>
        )}
      </span>
    </>
  );
  return (
    <div className={`attach-chip ${error ? 'failed' : ''}`} aria-busy={uploading || undefined}>
      {open && fileId && kind === 'pdf' ? (
        <a
          className="attach-chip-open"
          href={viewAddress(fileId)}
          {...NEW_TAB}
          aria-label={t('files.openPdf', { name })}
        >
          {body}
        </a>
      ) : open ? (
        <button type="button" className="attach-chip-open" aria-label={t('files.preview', { name })} onClick={open}>
          {body}
        </button>
      ) : (
        body
      )}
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

// An HTML file as a page that works: its own scripts run in a closed frame, which loads nothing from the network and
// reaches nothing of Yana. A page without colors of its own reads as dark on light. Its links open in a new tab.
// The frame has no storage: the page gets one that lasts while it is open, so that a page that saves things still runs.
const PAGE_STORAGE =
  "<script>for(const name of['localStorage','sessionStorage']){const kept=new Map();Object.defineProperty(window,name,{value:{getItem:k=>kept.get(String(k))??null,setItem:(k,v)=>void kept.set(String(k),String(v)),removeItem:k=>void kept.delete(String(k)),clear:()=>kept.clear(),key:i=>[...kept.keys()][i]??null,get length(){return kept.size}}})}</script>";
const PAGE_HEAD = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; form-action 'none'"><base href="about:srcdoc" target="_blank"><style>html{color:#1a1a1a;font-family:system-ui,sans-serif}</style>${PAGE_STORAGE}`;
// A link to a place in the page itself stays in the frame. No quotes: the link may be in a string of a script.
const pageOf = (text: string) => PAGE_HEAD + text.replace(/<a\b(?=[^>]*\bhref\s*=\s*["']?#)/gi, '<a target=_self');
const isPage = (file: FileTextView) => file.kind === 'code' && /\.html?$/i.test(file.name) && !file.truncated;

// A file's text, shown as its kind reads best: Markdown formatted, CSV as a table, an HTML page as the page, the rest
// as it is. An Office file's is the text taken from it.
export function FileBody({ file }: { file: FileTextView }) {
  const { t } = useTranslation();
  let body: ReactNode;
  if (file.kind === 'markdown') body = <Markdown text={file.text} />;
  else if (isPage(file))
    body = (
      <iframe
        className="file-page"
        title={file.name}
        allow="clipboard-write *"
        sandbox="allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={pageOf(file.text)}
      />
    );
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
      <pre className="file-text" dir={file.kind === 'text' || isOffice(file.kind) ? 'auto' : 'ltr'}>
        {file.text}
      </pre>
    );
  return (
    <>
      {isOffice(file.kind) && <p className="supporting">{t('files.officeText')}</p>}
      {body}
      {file.truncated && <p className="supporting">{t('files.truncated')}</p>}
    </>
  );
}

// How a preview reads a file's text: never for a picture, a video or a file that Yana does not read (their /text
// answers 400).
export const previewText = (file: FileRef | null) => ({
  enabled: file !== null && !['image', 'video', 'other'].includes(file.kind),
  queryKey: ['file-text', file?.id, file?.version],
  queryFn: () => api<FileTextView>('GET', at(file?.id ?? '', 'text', file?.version)),
});

// A file's preview, in a dialog: its versions, once it was changed, its text, Use in chat, Full screen, Download and
// Close.
export function FilePreview({
  file: opened,
  onClose: close,
  onUse,
  computer = false,
}: {
  file: FileRef | null;
  onClose: () => void;
  // Use in chat; left out where the file is already on the message.
  onUse?: (file: FileRef) => void;
  // Whether its assistant can open on its computer what Yana cannot read.
  computer?: boolean;
}) {
  const { t } = useTranslation();
  // Another version than the one that was opened, chosen here.
  const [chosen, setChosen] = useState<FileRef | null>(null);
  const file = chosen && opened?.id === chosen.id ? chosen : opened;
  // Full screen: the file and the buttons above it. The preview fills its window, a browser that can also gives it the
  // whole screen, and the phone app lets it turn on its side.
  const phone = usePhone();
  const body = useRef<HTMLDivElement>(null);
  const exit = useRef<HTMLButtonElement>(null);
  const [full, setFull] = useState(false);
  const fill = () => {
    setFull(true);
    // Not the dialog itself: browsers refuse one.
    if (!phone) body.current?.parentElement?.requestFullscreen?.().catch(() => {});
  };
  useEffect(() => {
    if (!full) return;
    // The button that was pressed goes away, both ways: the keyboard goes on from the one that takes its place.
    const dialog = body.current?.closest('dialog');
    exit.current?.focus();
    phone?.call('full-screen', true).catch(() => {});
    const changed = () => {
      if (!document.fullscreenElement) setFull(false);
    };
    document.addEventListener('fullscreenchange', changed);
    return () => {
      document.removeEventListener('fullscreenchange', changed);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      phone?.call('full-screen', false).catch(() => {});
      for (const more of dialog?.querySelectorAll<HTMLElement>('.file-preview-actions [aria-haspopup]') ?? [])
        more.focus();
    };
  }, [full, phone]);
  // The next file opens as a preview, however this one went away.
  useEffect(() => {
    if (!opened) setFull(false);
  }, [opened]);
  const onClose = () => {
    setChosen(null);
    close();
  };
  const versions = useQuery(fileVersions(opened?.id ?? null));
  // The other version is only looked at: what goes into the chat is the file as it is now.
  const other = file?.version !== undefined && file.version === versions.data?.kept?.version;
  // A picture is shown from its resized copy; it has no text.
  const image = file?.kind === 'image';
  const shownAs = file && sizedAddress(file.id, file.version);
  const video = file?.kind === 'video';
  const unread = file?.kind === 'other';
  const [broken, setBroken] = useState<string | null>(null);
  const text = useQuery(previewText(file));
  const name = file?.name ?? '';
  const gone = text.error instanceof ApiError && text.error.status === 404;
  // A video has the player's own full screen.
  const fillable = image ? broken !== shownAs : text.isSuccess;
  const { canShare, share, stopSharing, shareDialog } = useShare();
  useEffect(() => {
    if (!opened) stopSharing();
  }, [opened, stopSharing]);
  const shares = file !== null && canShare(file);
  const more = file
    ? [
        ...(fillable ? [{ label: t('screen.fullScreen'), icon: <Maximize size={16} />, onSelect: fill }] : []),
        ...(shares
          ? [{ label: t('files.download'), icon: <Download size={16} />, onSelect: () => downloadFile(file) }]
          : []),
      ]
    : [];
  // Above the file, and on a narrow screen under it, near the thumb.
  const actions = file && (
    <>
      <Button variant="primary" onClick={() => (shares ? share(file) : downloadFile(file))}>
        {shares ? <Share size={16} aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
        {t(shares ? 'files.share' : 'files.download')}
      </Button>
      {onUse && !other && (computer || (!video && !unread)) && (
        <Button variant="tonal" onClick={() => onUse(file)}>
          <MessageCircle size={16} aria-hidden="true" />
          {t('files.useInChat')}
        </Button>
      )}
      {more.length > 0 && <RowMenu label={t('files.moreActions', { name })} items={more} />}
    </>
  );
  return (
    <>
      <Dialog
        open={file !== null}
        className={`file-preview ${full ? 'file-full' : ''}`}
        onBack={full ? () => setFull(false) : undefined}
        title={
          <span className="file-preview-title">
            {file && <FileIcon kind={file.kind} />}
            <bdi className="file-name">{name}</bdi>
          </span>
        }
        onClose={onClose}
        actions={
          file &&
          !gone &&
          (full ? (
            <button
              ref={exit}
              type="button"
              className="icon-button"
              aria-label={t('screen.exitFullScreen')}
              title={t('screen.exitFullScreen')}
              onClick={() => setFull(false)}
            >
              <Minimize size={18} aria-hidden="true" />
            </button>
          ) : (
            <div className="file-preview-actions wide-only">{actions}</div>
          ))
        }
      >
        {file && !gone && !full && <FileVersionsLine file={file} onView={setChosen} onRestored={setChosen} />}
        <div ref={body} className={`file-preview-body ${image || video ? 'image' : ''}`}>
          {file && image ? (
            broken === shownAs ? (
              <Notice>{t('files.imageFailed')}</Notice>
            ) : (
              <img
                className="file-image"
                src={shownAs ?? undefined}
                alt={name}
                decoding="async"
                onError={() => setBroken(shownAs)}
              />
            )
          ) : null}
          {file && video ? (
            broken === shownAs ? (
              <Notice>{t('files.videoFailed')}</Notice>
            ) : (
              <Player
                key={shownAs}
                id={file.id}
                version={file.version}
                name={name}
                onError={() => setBroken(shownAs)}
              />
            )
          ) : null}
          {unread && <Notice>{t('files.notShown')}</Notice>}
          {!image && !video && !unread && text.isPending && <Loading label={t('files.opening', { name })} />}
          {gone && <Notice>{t('files.deleted')}</Notice>}
          {text.isError && !gone && <Notice tone="error">{text.error.message}</Notice>}
          {text.data && !text.isError && <FileBody file={text.data} />}
        </div>
        {file && !gone && !full && <div className="file-preview-actions under">{actions}</div>}
      </Dialog>
      {shareDialog}
    </>
  );
}
