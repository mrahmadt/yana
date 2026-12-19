import { HookStandardSchema, type RoutineHook } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { KeyRound, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { Button, Field, Notice } from '../components/ui';
import { CopyField } from '../setup/step-remote';

// The address of a task that other services start, and its key. The key is shown here once, right after it is made.
export function HookDetails({
  path,
  userId,
  admin,
  onKey,
  onBusy,
}: {
  path: string;
  userId: string;
  admin: boolean;
  onKey: () => void;
  // The dialog stays open until the one-time key has arrived.
  onBusy: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const hook = useQuery({
    queryKey: ['routine-hook', userId, path],
    queryFn: () => api<RoutineHook>('GET', `${path}/hook`),
    networkMode: 'always',
  });
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Replace only a key the server says exists. If another tab made one meanwhile, the server refuses a plain Create.
  const make = async (replace: boolean) => {
    if (busy) return;
    setBusy(true);
    onBusy(true);
    setError(null);
    try {
      setKey((await api<{ key: string }>('POST', `${path}/hook/key`, { replace })).key);
      onKey();
    } catch (cause) {
      setError(errorText(cause));
      void hook.refetch();
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };
  if (hook.isPending) return <Loading shape="rows" />;
  if (hook.isError)
    return (
      <Notice tone="error">
        {errorText(hook.error)}
        <Button onClick={() => void hook.refetch()}>{t('chat.tryAgain')}</Button>
      </Notice>
    );
  const { url, reach, hasKey, hasGithub, hasStandard } = hook.data;
  const changed = () => {
    onKey();
    void hook.refetch();
  };
  const example = `curl -X POST '${url}' -H 'Authorization: Bearer ${key ?? '<key>'}' -H 'Idempotency-Key: order-1042' -H 'Content-Type: application/json' -d '{"order":"1042"}'`;
  return (
    <div className="stack">
      <div className="stack-8">
        <span className="label">{t('routines.webhook.addressLabel')}</span>
        <CopyField value={url} label={t('routines.webhook.addressLabel')} />
        {reach === 'local' && (
          <Notice>
            {t(admin ? 'routines.webhook.local' : 'routines.webhook.localMember')}{' '}
            {admin && <Link to="/settings/server/remote">{t('routines.webhook.openRemote')}</Link>}
          </Notice>
        )}
      </div>
      <div className="stack-8">
        <span className="label">{t('routines.webhook.keyLabel')}</span>
        {key ? (
          <>
            <CopyField value={key} label={t('routines.webhook.keyLabel')} />
            <Notice>{t('routines.webhook.keyOnce')}</Notice>
          </>
        ) : (
          <p className="supporting">{t(hasKey ? 'routines.webhook.rotateHint' : 'routines.webhook.noKey')}</p>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        {!key && (
          <div className="row">
            <Button
              variant={hasKey ? 'secondary' : 'primary'}
              busy={busy}
              disabled={busy}
              onClick={() => void make(hasKey)}
            >
              <KeyRound size={16} aria-hidden="true" />
              {t(hasKey ? 'routines.webhook.rotate' : 'routines.webhook.create')}
            </Button>
          </div>
        )}
      </div>
      <div className="stack-8">
        <span className="label">{t('routines.webhook.example')}</span>
        <p className="supporting">{t('routines.webhook.exampleHint')}</p>
        <CopyField value={example} label={t('routines.webhook.example')} />
      </div>
      <GithubSecret path={path} has={hasGithub} onChange={changed} onBusy={onBusy} />
      <StandardSecret path={path} has={hasStandard} onChange={changed} />
    </div>
  );
}

// A secret that Yana makes for GitHub's Secret field, shown once like the key.
function GithubSecret({
  path,
  has,
  onChange,
  onBusy,
}: {
  path: string;
  has: boolean;
  onChange: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (request: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    onBusy(true);
    setError(null);
    try {
      await request();
      onChange();
    } catch (cause) {
      setError(errorText(cause));
      onChange();
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };
  const make = () =>
    act(async () => {
      setSecret((await api<{ secret: string }>('POST', `${path}/hook/github`, { replace: has })).secret);
    });
  const remove = () =>
    act(async () => {
      await api('DELETE', `${path}/hook/github`);
      setSecret(null);
    });
  return (
    <div className="stack-8">
      <span className="label">{t('routines.webhook.github.title')}</span>
      <p className="supporting">{t('routines.webhook.github.hint')}</p>
      {secret ? (
        <>
          <CopyField value={secret} label={t('routines.webhook.github.secret')} />
          <Notice>{t('routines.webhook.github.once')}</Notice>
        </>
      ) : (
        has && <p className="supporting">{t('routines.webhook.github.rotateHint')}</p>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {!secret && (
        <div className="row">
          <Button busy={busy} disabled={busy} onClick={() => void make()}>
            <KeyRound size={16} aria-hidden="true" />
            {t(has ? 'routines.webhook.github.rotate' : 'routines.webhook.github.create')}
          </Button>
          {has && (
            <Button variant="danger-outline" disabled={busy} onClick={() => void remove()}>
              <Trash2 size={16} aria-hidden="true" />
              {t('routines.webhook.github.remove')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// The signing secret of a service that follows Standard Webhooks. Pasted here and never shown again.
function StandardSecret({ path, has, onChange }: { path: string; has: boolean; onChange: () => void }) {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const act = async (request: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await request();
      setValue('');
      onChange();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    const parsed = HookStandardSchema.safeParse({ secret: value });
    setInvalid(!parsed.success);
    if (parsed.success) void act(() => api('PUT', `${path}/hook/standard`, parsed.data));
  };
  return (
    <form
      className="stack-8"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <span className="label">{t('routines.webhook.standard.title')}</span>
      <p className="supporting">{t('routines.webhook.standard.hint')}</p>
      {has && <Notice tone="success">{t('routines.webhook.standard.saved')}</Notice>}
      <Field
        label={t(has ? 'routines.webhook.standard.replace' : 'routines.webhook.standard.secret')}
        error={invalid ? t('routines.webhook.standard.invalid') : error}
      >
        {(props) => (
          <input
            {...props}
            className="input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setInvalid(false);
            }}
          />
        )}
      </Field>
      <div className="row">
        <Button type="submit" busy={busy} disabled={busy || !value.trim()}>
          {t('routines.webhook.standard.save')}
        </Button>
        {has && (
          <Button
            variant="danger-outline"
            disabled={busy}
            onClick={() => void act(() => api('DELETE', `${path}/hook/standard`))}
          >
            <Trash2 size={16} aria-hidden="true" />
            {t('routines.webhook.standard.remove')}
          </Button>
        )}
      </div>
    </form>
  );
}
