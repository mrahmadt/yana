import { type FormEvent, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppLoading, Button, Field, Logo, Notice } from '../components/ui';
import type { ConnectProblem, ConnectStart, DesktopBridge } from './bridge';

// The desktop app's own screens: which Yana server to open, and what to do when it does not load.
export function ConnectPage({ bridge }: { bridge: DesktopBridge }) {
  const [start, setStart] = useState<ConnectStart | null>(null);
  const [changing, setChanging] = useState(false);

  useEffect(() => {
    void bridge.start().then(setStart);
  }, [bridge]);

  if (!start) return <AppLoading />;
  if (start.mode === 'unreachable') {
    if (!changing) return <Unreachable bridge={bridge} server={start.server} onChange={() => setChanging(true)} />;
    // From Can't reach, Cancel goes back to it without trying the server again.
    return <EnterAddress bridge={bridge} current={start.server} onCancel={() => setChanging(false)} />;
  }
  // From the menu, the current server is filled in and Cancel opens it again.
  return <EnterAddress bridge={bridge} current={start.server ?? null} />;
}

function EnterAddress({
  bridge,
  current,
  onCancel,
}: {
  bridge: DesktopBridge;
  current: string | null;
  onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const [address, setAddress] = useState(current ?? '');
  const [busy, setBusy] = useState(false);
  // Cancel was pressed and the window is opening the current server again.
  const [leaving, setLeaving] = useState(false);

  const cancel = () => {
    if (onCancel) {
      onCancel();
      return;
    }
    setLeaving(true);
    void bridge.retry();
  };
  const [problem, setProblem] = useState<ConnectProblem | null>(null);

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    const result = await bridge.connect(address);
    // When it worked, the window is already opening the server.
    if (result.ok) return;
    setBusy(false);
    setProblem(result.problem);
  };

  const submit = (
    <Button type="submit" variant="primary" busy={busy} disabled={!address.trim() || leaving}>
      {t('desktop.connect.submit')}
    </Button>
  );

  return (
    <main className="auth-frame">
      <Logo />
      <form className="stack" onSubmit={connect} noValidate>
        <div className="stack-8">
          <h1>{t('desktop.connect.title')}</h1>
          <p className="supporting">{t('desktop.connect.text')}</p>
        </div>
        {problem === 'unreachable' && (
          <Notice tone="error">
            <p>{t('desktop.connect.unreachable')}</p>
            {bridge.platform === 'darwin' && <p>{t('desktop.localNetwork')}</p>}
          </Notice>
        )}
        {problem === 'not-yana' && <Notice tone="error">{t('desktop.connect.notYana')}</Notice>}
        <Field
          label={t('desktop.connect.address')}
          hint={t('desktop.connect.addressHint')}
          error={problem === 'invalid' ? t('desktop.connect.invalid') : null}
        >
          {(props) => (
            <input
              {...props}
              className="input"
              type="url"
              inputMode="url"
              autoComplete="url"
              spellCheck={false}
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              required
            />
          )}
        </Field>
        {current ? (
          <div className="row">
            {submit}
            <Button variant="quiet" busy={leaving} disabled={busy} onClick={cancel}>
              {t('common.cancel')}
            </Button>
          </div>
        ) : (
          submit
        )}
      </form>
    </main>
  );
}

function Unreachable({ bridge, server, onChange }: { bridge: DesktopBridge; server: string; onChange: () => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);

  const retry = async () => {
    setBusy(true);
    // The window opens the server again; when it still does not load, this page comes back.
    await bridge.retry();
  };

  return (
    <main className="auth-frame">
      <Logo />
      <div className="stack">
        <div className="stack-8">
          <h1>{t('desktop.unreachable.title')}</h1>
          <p className="supporting">
            <bdi>{server}</bdi>
          </p>
        </div>
        <p>{t('desktop.unreachable.text')}</p>
        {bridge.platform === 'darwin' && <p>{t('desktop.localNetwork')}</p>}
        <div className="row">
          <Button variant="primary" busy={busy} onClick={retry}>
            {t('desktop.unreachable.retry')}
          </Button>
          <Button onClick={onChange} disabled={busy}>
            {t('desktop.unreachable.change')}
          </Button>
        </div>
      </div>
    </main>
  );
}
