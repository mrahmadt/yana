import { HookStandardSchema, type RoutineHook } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronLeft, KeyRound, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { Button, Field, Notice } from '../components/ui';
import { CopyField } from '../setup/step-remote';

type Caller = 'github' | 'standard' | 'key';
type Flags = Partial<Pick<RoutineHook, 'hasKey' | 'hasGithub' | 'hasStandard'>>;
// An action gives the flags its confirmed write changed, so the dialog is right even if the refresh after it fails.
type Run = (action: () => Promise<Flags | undefined>) => Promise<boolean>;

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
  const client = useQueryClient();
  const queryKey = ['routine-hook', userId, path];
  const hook = useQuery({
    queryKey,
    queryFn: () => api<RoutineHook>('GET', `${path}/hook`),
    networkMode: 'always',
  });
  // New secrets stay here until the dialog closes, also while another caller's setup is open.
  const [key, setKey] = useState<string | null>(null);
  const [githubSecret, setGithubSecret] = useState<string | null>(null);
  // The caller whose setup is open, or null for the list of callers.
  const [caller, setCaller] = useState<Caller | null>(null);
  const [returnTo, setReturnTo] = useState<Caller | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const buttons = useRef(new Map<Caller, HTMLButtonElement>());
  const ids = useId();
  const open = (next: Caller | null) => {
    setReturnTo(next ? null : caller);
    setCaller(next);
  };
  const ready = !hook.isPending && !!hook.data;
  useEffect(() => {
    if (!ready) return;
    const frame = requestAnimationFrame(() => {
      const button = !caller && returnTo ? buttons.current.get(returnTo) : undefined;
      (button ?? heading.current)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [caller, returnTo, ready]);
  const [error, setError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  // One change at a time across the key and both secrets, and the dialog stays open until it ends.
  const [busy, setBusy] = useState(false);
  const run: Run = async (action) => {
    if (busy) return false;
    setBusy(true);
    onBusy(true);
    try {
      const flags = await action();
      if (flags) client.setQueryData<RoutineHook>(queryKey, (old) => old && { ...old, ...flags });
      return true;
    } finally {
      setBusy(false);
      onBusy(false);
      onKey();
      void hook.refetch();
    }
  };
  // Replace only a key the server says exists. If another tab made one meanwhile, the server refuses a plain Create.
  const make = (replace: boolean) =>
    run(async () => {
      setError(null);
      setMaking(true);
      try {
        setKey((await api<{ key: string }>('POST', `${path}/hook/key`, { replace })).key);
        return { hasKey: true };
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setMaking(false);
      }
    });
  if (hook.isPending) return <Loading shape="rows" />;
  // Once the details are on screen they stay, with a secret made here: a failed refresh only says so.
  if (!hook.data)
    return (
      <Notice tone="error">
        {errorText(hook.error)}
        <Button onClick={() => void hook.refetch()}>{t('chat.tryAgain')}</Button>
      </Notice>
    );
  const { url, reach, hasKey, hasGithub, hasStandard } = hook.data;
  const example = `curl -X POST '${url}' -H 'Authorization: Bearer ${key ?? '<key>'}' -H 'Idempotency-Key: order-1042' -H 'Content-Type: application/json' -d '{"order":"1042"}'`;
  const callers: { id: Caller; done: boolean; status: string }[] = [
    { id: 'github', done: hasGithub, status: t(hasGithub ? 'routines.connect.saved' : 'routines.connect.notSet') },
    {
      id: 'standard',
      done: hasStandard,
      status: t(hasStandard ? 'routines.connect.saved' : 'routines.connect.notSet'),
    },
    { id: 'key', done: hasKey, status: t(hasKey ? 'routines.connect.keyMade' : 'routines.connect.noKey') },
  ];
  return (
    <div className="stack">
      {hook.isError && <Notice tone="warning">{t('routines.webhook.refreshFailed')}</Notice>}
      {!caller ? (
        <>
          <h3 className="routine-view-title" ref={heading} tabIndex={-1} id={`${ids}-question`}>
            {t('routines.connect.question')}
          </h3>
          <p className="supporting">{t('routines.connect.hint')}</p>
          <ul className="routine-ideas-list" aria-labelledby={`${ids}-question`}>
            {callers.map((item) => (
              <li key={item.id}>
                <Button
                  ref={(button) => {
                    if (button) buttons.current.set(item.id, button);
                    else buttons.current.delete(item.id);
                  }}
                  className="routine-idea"
                  disabled={busy}
                  aria-labelledby={`${ids}-${item.id}`}
                  aria-describedby={`${ids}-${item.id}-hint ${ids}-${item.id}-status`}
                  onClick={() => open(item.id)}
                >
                  <span className="routine-caller-head">
                    <span className="routine-idea-title" id={`${ids}-${item.id}`}>
                      {t(`routines.connect.${item.id}`)}
                    </span>
                    <span className={item.done ? 'pill done' : 'pill'} id={`${ids}-${item.id}-status`}>
                      {item.done && <Check size={12} aria-hidden="true" />}
                      {item.status}
                    </span>
                  </span>
                  <span className="supporting" id={`${ids}-${item.id}-hint`}>
                    {t(`routines.connect.${item.id}Hint`)}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <div className="row">
            <Button disabled={busy} onClick={() => open(null)}>
              <ChevronLeft size={16} aria-hidden="true" />
              {t('routines.connect.back')}
            </Button>
          </div>
          <h3 className="routine-view-title" ref={heading} tabIndex={-1}>
            {t(`routines.connect.${caller}`)}
          </h3>
          <div className="stack-8">
            <span className="label">{t('routines.webhook.addressLabel')}</span>
            <CopyField value={url} label={t('routines.webhook.addressLabel')} />
            {reach === 'local' && (
              <Notice>
                {t(admin ? 'routines.webhook.local' : 'routines.webhook.localMember')}{' '}
                {admin && !busy && <Link to="/settings/server/remote">{t('routines.webhook.openRemote')}</Link>}
              </Notice>
            )}
          </div>
          {caller === 'key' && (
            <>
              <div className="stack-8">
                <span className="label">{t('routines.webhook.keyLabel')}</span>
                {key ? (
                  <>
                    <CopyField value={key} label={t('routines.webhook.keyLabel')} />
                    <Notice>{t('routines.webhook.keyOnce')}</Notice>
                  </>
                ) : (
                  <p className="supporting">
                    {t(
                      hasKey
                        ? 'routines.webhook.rotateHint'
                        : hasGithub || hasStandard
                          ? 'routines.webhook.keyOptional'
                          : 'routines.webhook.noKey',
                    )}
                  </p>
                )}
                {error && <Notice tone="error">{error}</Notice>}
                {!key && (
                  <div className="row">
                    <Button variant="primary" busy={making} disabled={busy} onClick={() => void make(hasKey)}>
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
            </>
          )}
          {caller === 'github' && (
            <GithubSecret
              path={path}
              has={hasGithub}
              busy={busy}
              run={run}
              secret={githubSecret}
              setSecret={setGithubSecret}
            />
          )}
          {caller === 'standard' && <StandardSecret path={path} has={hasStandard} busy={busy} run={run} />}
        </>
      )}
    </div>
  );
}

// A secret that Yana makes for GitHub's Secret field, shown once like the key.
function GithubSecret({
  path,
  has,
  busy,
  run,
  secret,
  setSecret,
}: {
  path: string;
  has: boolean;
  busy: boolean;
  run: Run;
  // Kept by the dialog, so that it stays on screen after Back.
  secret: string | null;
  setSecret: (secret: string | null) => void;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const [acting, setActing] = useState<'make' | 'remove' | null>(null);
  const act = (which: 'make' | 'remove', request: () => Promise<void>) =>
    run(async () => {
      setError(null);
      setActing(which);
      try {
        await request();
        return { hasGithub: which === 'make' };
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setActing(null);
      }
    });
  const make = () =>
    act('make', async () => {
      setSecret((await api<{ secret: string }>('POST', `${path}/hook/github`, { replace: has })).secret);
    });
  const remove = () =>
    act('remove', async () => {
      await api('DELETE', `${path}/hook/github`);
      setSecret(null);
    });
  return (
    <div className="stack-8">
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
          <Button busy={acting === 'make'} disabled={busy} onClick={() => void make()}>
            <KeyRound size={16} aria-hidden="true" />
            {t(has ? 'routines.webhook.github.rotate' : 'routines.webhook.github.create')}
          </Button>
          {has && (
            <Button variant="danger-outline" busy={acting === 'remove'} disabled={busy} onClick={() => void remove()}>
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
function StandardSecret({ path, has, busy, run }: { path: string; has: boolean; busy: boolean; run: Run }) {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [acting, setActing] = useState<'save' | 'remove' | null>(null);
  const act = (which: 'save' | 'remove', request: () => Promise<unknown>) =>
    run(async () => {
      setError(null);
      setActing(which);
      try {
        await request();
        setValue('');
        return { hasStandard: which === 'save' };
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setActing(null);
      }
    });
  const save = () => {
    const parsed = HookStandardSchema.safeParse({ secret: value });
    setInvalid(!parsed.success);
    if (parsed.success) void act('save', () => api('PUT', `${path}/hook/standard`, parsed.data));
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
        <Button type="submit" busy={acting === 'save'} disabled={busy || !value.trim()}>
          {t('routines.webhook.standard.save')}
        </Button>
        {has && (
          <Button
            variant="danger-outline"
            busy={acting === 'remove'}
            disabled={busy}
            onClick={() => void act('remove', () => api('DELETE', `${path}/hook/standard`))}
          >
            <Trash2 size={16} aria-hidden="true" />
            {t('routines.webhook.standard.remove')}
          </Button>
        )}
      </div>
    </form>
  );
}
