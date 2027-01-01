import { Share } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '../components/overlay';
import { Button } from '../components/ui';
import { isolate } from '../i18n/format';
import { usePhone } from '../phone/bridge';
import { downloadAddress, type FileRef } from './files';

// Sharing a file to another app: the file itself, through the list of apps of the phone or computer.

// A file that is ready sooner is shared without a word.
const QUIET_MS = 400;

export function downloadFile(file: FileRef) {
  const link = document.createElement('a');
  link.href = downloadAddress(file.id, file.version);
  link.download = file.name;
  link.click();
}

// The only files of Yana that Chrome, Edge and their like share (Chromium's FILE_TYPES.md). Their `canShare` says yes to
// every file, and `share` then refuses the others.
const CHROMIUM =
  /\.(avif|bmp|css|csv|gif|html?|ico|jpe?g|m4[av]|mp[34]|mpe?g|og[agv]|pdf|png|svg|text|tiff?|txt|wav|webm|webp)$/i;

// Whether this browser shares a file of this name. None does on a page without https, and not Yana Desktop.
export function browserShares(name: string): boolean {
  if (typeof navigator === 'undefined' || !navigator.canShare) return false;
  if (/ Electron\//.test(navigator.userAgent)) return false;
  if (/ Chrome\//.test(navigator.userAgent) && !CHROMIUM.test(name)) return false;
  return navigator.canShare({ files: [new File([], name, { type: 'text/plain' })] });
}

// `canShare`: when not, Download takes the place of Share. `shareDialog` goes on the page.
export function useShare() {
  const { t } = useTranslation();
  const phone = usePhone();
  const job = useRef<AbortController | null>(null);
  const [asked, setAsked] = useState<{ file: FileRef; made?: File; failed?: boolean } | null>(null);
  const stopSharing = useCallback(() => {
    job.current?.abort();
    job.current = null;
    setAsked(null);
  }, []);
  useEffect(() => () => job.current?.abort(), []);

  const send = async (file: FileRef, made: File, pressedNow = false) => {
    try {
      await navigator.share({ files: [made] });
    } catch (cause) {
      const why = cause instanceof DOMException ? cause.name : '';
      // The list of apps opens only soon after a press: a file that took longer waits for another one.
      if (why === 'NotAllowedError' && !pressedNow) return setAsked({ file, made });
      if (why !== 'AbortError') return setAsked({ file, failed: true });
    }
    stopSharing();
  };
  const share = async (file: FileRef) => {
    // The phone app opens the phone's list of apps for a download.
    if (phone) return downloadFile(file);
    stopSharing();
    const mine = new AbortController();
    job.current = mine;
    const slow = setTimeout(() => setAsked({ file }), QUIET_MS);
    try {
      const response = await fetch(downloadAddress(file.id, file.version), { signal: mine.signal });
      if (!response.ok) throw new Error(String(response.status));
      const blob = await response.blob();
      const made = new File([blob], file.name, { type: blob.type.split(';')[0] });
      clearTimeout(slow);
      if (!mine.signal.aborted) await send(file, made);
    } catch {
      clearTimeout(slow);
      if (!mine.signal.aborted) setAsked({ file, failed: true });
    }
  };

  const name = isolate(asked?.file.name ?? '');
  const shareDialog = (
    <Dialog open={asked !== null} className="compact-confirm" title={t('files.shareTitle')} onClose={stopSharing}>
      <p role="status">
        {asked?.failed
          ? t('files.shareFailed')
          : asked?.made
            ? t('files.shareReady', { name })
            : t('files.sharePreparing', { name })}
      </p>
      <div className="row spread">
        <Button
          variant="quiet"
          onClick={() => {
            if (asked) downloadFile(asked.file);
            stopSharing();
          }}
        >
          {t('files.download')}
        </Button>
        {!asked?.failed && (
          <Button
            variant="primary"
            busy={!asked?.made}
            onClick={() => asked?.made && void send(asked.file, asked.made, true)}
          >
            {asked?.made && <Share size={16} aria-hidden="true" />}
            {t('files.share')}
          </Button>
        )}
      </div>
    </Dialog>
  );
  return {
    canShare: (file: FileRef) => phone !== undefined || browserShares(file.name),
    share: (file: FileRef) => void share(file),
    stopSharing,
    shareDialog,
  };
}
