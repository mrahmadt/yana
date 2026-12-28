import type { ComputerApp, ComputerView } from '@app/contracts';
import RFB from '@novnc/novnc';
import {
  Check,
  Clipboard,
  FileText,
  Folder,
  Globe,
  Keyboard,
  LayoutGrid,
  Loader2,
  Maximize,
  Minimize,
  Monitor,
  MonitorOff,
  MousePointer2,
  SquareTerminal,
  Undo2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, errorText } from '../api';
import { Dialog, MenuButton } from '../components/overlay';
import { Tabs } from '../components/tabs';
import { Button } from '../components/ui';
import { usePhone } from '../phone/bridge';
import { answerAndReload } from './approval-card';
import { ComputerFilesView } from './computer-files';
import type { ComputerTab, ScreenFor } from './needs-you-card';
import { ScreenKeyboard, type ScreenKeyboardHandle } from './screen-keyboard';
import { press } from './screen-typing';
import { zoomable } from './screen-zoom';

type Mode = 'watch' | 'control';
const APPS = [
  ['browser', 'screen.browser', Globe],
  ['files', 'screen.fileManager', Folder],
  ['editor', 'screen.editor', FileText],
  ['terminal', 'screen.terminal', SquareTerminal],
] as const;
type Status = 'connecting' | 'connected' | 'lost' | 'failed';

// An assistant's screen, live: watching by default; Take control lets the person use the mouse and keyboard, and the
// assistant's work waits until Hand back. The server gives a link that works once and the password of the mode, so
// watching is the screen server's own rule. Text goes in and out through two boxes, which work on plain HTTP too.
export function ScreenPanel({
  assistant,
  open,
  needsYou,
  view: firstView = 'screen',
  onClose,
}: {
  assistant: { id: string; name: string };
  open: boolean;
  // Opened from a Needs you card: in control, with I'm done (hand back and answer) as the main button.
  needsYou?: ScreenFor;
  // The view it opens with. The screen is opened once it is looked at, and then stays, with the person's control.
  view?: ComputerTab;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const screen = useRef<HTMLDivElement>(null);
  const rfb = useRef<RFB | null>(null);
  // Each connect gets a number; an older one that finishes late is ended.
  const attempt = useRef(0);
  const clipboardBox = useRef<HTMLDivElement>(null);
  const copiedBox = useRef<HTMLTextAreaElement>(null);
  const keyboard = useRef<ScreenKeyboardHandle>(null);
  const zoom = useRef<ReturnType<typeof zoomable>>(null);
  const stageBox = useCallback((box: HTMLDivElement | null) => {
    if (!box) return;
    zoom.current = zoomable(box);
    return () => {
      zoom.current?.stop();
      zoom.current = null;
    };
  }, []);
  // A phone's keyboard is up for the computer.
  const [typing, setTyping] = useState(false);
  const [view, setView] = useState<ComputerTab>(firstView);
  const [looked, setLooked] = useState(firstView === 'screen');
  const [mode, setMode] = useState<Mode>('watch');
  const [status, setStatus] = useState<Status>('connecting');
  const [problem, setProblem] = useState<string | null>(null);
  const [clipboard, setClipboard] = useState(false);
  const [paste, setPaste] = useState('');
  const [copied, setCopied] = useState('');
  const [sent, setSent] = useState(false);
  // The computer was not running: opening the screen starts it first.
  const [starting, setStarting] = useState(false);

  const disconnect = useCallback(() => {
    const current = rfb.current;
    rfb.current = null;
    current?.disconnect();
  }, []);

  const connect = useCallback(
    async (next: Mode) => {
      disconnect();
      const mine = ++attempt.current;
      setMode(next);
      setStatus('connecting');
      setProblem(null);
      setStarting(false);
      try {
        const now = await api<ComputerView>('GET', `/api/assistants/${assistant.id}/computer`).catch(() => null);
        if (mine === attempt.current) setStarting(Boolean(now && now.state !== 'ready'));
        const { link, password } = await api<{ link: string; password: string }>(
          'POST',
          `/api/assistants/${assistant.id}/computer/screen`,
          { mode: next },
        );
        const target = screen.current;
        if (!target || mine !== attempt.current) return;
        const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/screen?link=${link}`;
        const view = new RFB(target, url, { credentials: { password } });
        view.scaleViewport = true;
        view.viewOnly = next === 'watch';
        view.background = 'transparent';
        view.addEventListener('connect', () => {
          // The first key after the assistant's own typing changes the keyboard of the computer, and a letter that this
          // keyboard lacks, as an Arabic one, is lost then. So that key is Shift, which types nothing.
          const { keysym, code } = press('ShiftLeft');
          view.sendKey(keysym, code);
          setStatus('connected');
        });
        view.addEventListener('disconnect', () => {
          // A view that this page closed on purpose says nothing. Control ends with the view: the server has handed back.
          if (rfb.current === view) {
            rfb.current = null;
            setMode('watch');
            setStatus((now) => (now === 'failed' ? now : 'lost'));
          }
        });
        view.addEventListener('securityfailure', () => setStatus('failed'));
        view.addEventListener('clipboard', (event) => setCopied((event as CustomEvent<{ text: string }>).detail.text));
        rfb.current = view;
      } catch (cause) {
        if (mine !== attempt.current) return;
        setProblem(errorText(cause));
        setMode('watch');
        setStatus('failed');
      }
    },
    [assistant.id, disconnect],
  );

  // Full screen: only the computer and a few buttons. The page fills its window, a browser that can also gives it the
  // whole screen, and the phone app lets it turn on its side; a phone's older app keeps it upright.
  const phone = usePhone();
  const panel = useRef<HTMLDivElement>(null);
  const larger = useRef<HTMLButtonElement>(null);
  const smaller = useRef<HTMLButtonElement>(null);
  const [full, setFull] = useState(false);
  const fill = () => {
    setClipboard(false);
    setFull(true);
    if (!phone) panel.current?.requestFullscreen?.().catch(() => {});
  };
  useEffect(() => {
    if (!full) return;
    // The button that was pressed is gone.
    if (rfb.current && !rfb.current.viewOnly) rfb.current.focus();
    else smaller.current?.focus();
    phone?.call('full-screen', true).catch(() => {});
    const changed = () => {
      if (!document.fullscreenElement) setFull(false);
    };
    document.addEventListener('fullscreenchange', changed);
    return () => {
      document.removeEventListener('fullscreenchange', changed);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      phone?.call('full-screen', false).catch(() => {});
      if (rfb.current && !rfb.current.viewOnly) rfb.current.focus();
      else larger.current?.focus();
    };
  }, [full, phone]);

  useEffect(() => {
    if (!open || !looked) return;
    void connect(needsYou ? 'control' : 'watch');
    return () => {
      disconnect();
      setClipboard(false);
      setFull(false);
    };
  }, [open, looked, connect, disconnect, needsYou]);

  // Opened below the screen, it may be out of view.
  useEffect(() => {
    if (clipboard) clipboardBox.current?.scrollIntoView({ block: 'nearest' });
  }, [clipboard]);

  // I'm done: the screen is handed back, then the assistant is told.
  const [finishing, setFinishing] = useState(false);
  const [finishProblem, setFinishProblem] = useState<string | null>(null);
  const finish = async () => {
    if (!needsYou) return;
    setFinishing(true);
    setFinishProblem(null);
    disconnect();
    const refused = await answerAndReload(needsYou.id, needsYou.decision ?? 'allow', () => {});
    setFinishing(false);
    if (refused) setFinishProblem(refused);
    else onClose();
  };

  const control = mode === 'control' && status !== 'lost' && status !== 'failed';
  const [opening, setOpening] = useState(false);
  const [appProblem, setAppProblem] = useState(false);
  const openApp = async (app: ComputerApp) => {
    setOpening(true);
    setAppProblem(false);
    await api('POST', `/api/assistants/${assistant.id}/computer/app`, { app }).catch(() => setAppProblem(true));
    setOpening(false);
  };

  // The keyboard goes with the control, and a field that goes away does not say that it lost the focus.
  useEffect(() => {
    if (control) return;
    setTyping(false);
    setAppProblem(false);
  }, [control]);
  const mainLabel = t(control ? (needsYou ? 'chat.needsYou.done' : 'screen.handBack') : 'screen.takeControl');
  const MainIcon = control ? (needsYou ? Check : Undo2) : MousePointer2;
  // In full screen the buttons are icons, to leave the room to the computer.
  const named = (label: string) => (full ? { 'aria-label': label, title: label } : {});
  const stage = (
    <>
      <div ref={stageBox} className="screen-stage" onPointerDownCapture={() => keyboard.current?.forget()}>
        <div className="screen-view">
          <div ref={screen} className="screen-picture" data-mode={mode} />
        </div>
        {status !== 'connected' && (
          <div className="screen-message" role={status === 'failed' ? 'alert' : 'status'}>
            {status === 'connecting' ? (
              <>
                <Monitor size={32} aria-hidden="true" />
                <p>{t(starting ? 'screen.starting' : 'screen.connecting')}</p>
              </>
            ) : (
              <>
                <MonitorOff size={32} aria-hidden="true" />
                <p>{problem ?? t(status === 'lost' ? 'screen.lost' : 'screen.failed')}</p>
                <Button onClick={() => void connect(mode)}>{t('screen.again')}</Button>
                <Link to={`/settings/assistant/${assistant.id}/computer`}>{t('screen.settings')}</Link>
              </>
            )}
          </div>
        )}
      </div>
      {control && (
        <ScreenKeyboard
          ref={keyboard}
          onOpen={(up) => {
            if (up) zoom.current?.hold();
            else zoom.current?.release();
            setTyping(up);
            // A tap on the screen leaves the keyboard up.
            if (rfb.current) rfb.current.focusOnClick = !up;
          }}
          send={(key, down) => rfb.current?.sendKey(key.keysym, key.code, down)}
        />
      )}
      {finishProblem && (
        <p className="field-error" role="alert">
          {finishProblem}
        </p>
      )}
      {control && appProblem && (
        <p className="field-error" role="alert">
          {t('screen.appFailed')}
        </p>
      )}
      <div className="screen-bar">
        {!full && (
          <p className="supporting" dir="auto">
            {needsYou
              ? t('screen.needsYouText', { name: assistant.name, reason: needsYou.reason })
              : t(control ? 'screen.controlText' : 'screen.watchText', { name: assistant.name })}
          </p>
        )}
        <div className={full ? 'screen-tools' : 'screen-actions'}>
          {control && (
            <Button
              variant="tonal"
              className="screen-keyboard-open"
              {...named(t('screen.keyboard'))}
              disabled={status !== 'connected'}
              onClick={() => {
                setClipboard(false);
                keyboard.current?.open();
              }}
            >
              <Keyboard size={18} aria-hidden="true" />
              {!full && t('screen.keyboard')}
            </Button>
          )}
          {control && (
            <MenuButton
              label={t('screen.apps')}
              title={full ? t('screen.apps') : undefined}
              disabled={status !== 'connected' || opening}
              className="button tonal"
              placement={full ? 'auto' : 'up'}
              trigger={
                <>
                  {opening ? (
                    <Loader2 className="spinner" size={18} aria-hidden="true" />
                  ) : (
                    <LayoutGrid size={18} aria-hidden="true" />
                  )}
                  {!full && t('screen.apps')}
                </>
              }
            >
              {(close) =>
                APPS.map(([app, label, Icon]) => (
                  <button
                    key={app}
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      close();
                      // What the person types next is for the app.
                      rfb.current?.focus();
                      void openApp(app);
                    }}
                  >
                    <Icon size={18} aria-hidden="true" />
                    {t(label)}
                  </button>
                ))
              }
            </MenuButton>
          )}
          {control && !full && (
            <Button variant="tonal" aria-pressed={clipboard} onClick={() => setClipboard(!clipboard)}>
              <Clipboard size={18} aria-hidden="true" />
              {t('screen.clipboard')}
            </Button>
          )}
          {full && (
            <button
              ref={smaller}
              type="button"
              className="button tonal"
              {...named(t('screen.exitFullScreen'))}
              onClick={() => setFull(false)}
            >
              <Minimize size={20} aria-hidden="true" />
            </button>
          )}
          <Button
            variant="primary"
            {...named(mainLabel)}
            disabled={status === 'connecting'}
            busy={finishing}
            onClick={() => void (control && needsYou ? finish() : connect(control ? 'watch' : 'control'))}
          >
            {full ? !finishing && <MainIcon size={20} aria-hidden="true" /> : mainLabel}
          </Button>
        </div>
      </div>
      {control && clipboard && (
        <div className="screen-clipboard stack-8" ref={clipboardBox}>
          <label className="field">
            <span className="label">{t('screen.pasteLabel')}</span>
            <textarea
              className="input"
              rows={2}
              dir="auto"
              value={paste}
              onChange={(event) => {
                setPaste(event.target.value);
                setSent(false);
              }}
            />
            <span className="supporting">{t(sent ? 'screen.pasteSent' : 'screen.pasteHint')}</span>
          </label>
          <div className="row">
            <Button
              disabled={!paste || status !== 'connected'}
              onClick={() => {
                rfb.current?.clipboardPasteFrom(paste);
                setSent(true);
              }}
            >
              {t('screen.send')}
            </Button>
          </div>
          <label className="field">
            <span className="label">{t('screen.copiedLabel')}</span>
            <textarea ref={copiedBox} className="input" rows={2} dir="auto" readOnly value={copied} />
          </label>
          <div className="row">
            <Button
              disabled={!copied}
              onClick={() => {
                // The browser's clipboard is closed to pages on plain HTTP: the selected text is copied instead.
                const box = copiedBox.current;
                box?.select();
                if (navigator.clipboard && window.isSecureContext)
                  void navigator.clipboard.writeText(copied).catch(() => {});
                else document.execCommand('copy');
              }}
            >
              {t('screen.copy')}
            </Button>
          </div>
        </div>
      )}
    </>
  );
  return (
    <Dialog
      open={open}
      className={`screen-dialog ${full ? 'screen-full' : ''}`}
      title={
        <span className="screen-title">
          <span>{t('screen.title', { name: assistant.name })}</span>
          {looked && (
            <span className={`status ${control ? 'passed' : 'muted'}`}>
              {t(control ? 'screen.controlling' : 'screen.watching')}
            </span>
          )}
        </span>
      }
      onClose={onClose}
      onBack={full ? () => setFull(false) : undefined}
      actions={
        view === 'screen' && (
          <button
            ref={larger}
            type="button"
            className="icon-button"
            aria-label={t('screen.fullScreen')}
            title={t('screen.fullScreen')}
            onClick={fill}
          >
            <Maximize size={18} aria-hidden="true" />
          </button>
        )
      }
    >
      <Tabs
        label={t('screen.views')}
        tabs={[
          { id: 'screen', label: t('screen.screen') },
          { id: 'files', label: t('screen.files') },
        ]}
        selected={view}
        onSelect={(next) => {
          setView(next);
          if (next === 'screen') setLooked(true);
        }}
        keep={{
          screen: (
            <div ref={panel} className="stack screen-panel" data-typing={typing || undefined}>
              {stage}
            </div>
          ),
        }}
      >
        <div className="computer-files">
          <ComputerFilesView assistant={assistant} />
        </div>
      </Tabs>
    </Dialog>
  );
}
