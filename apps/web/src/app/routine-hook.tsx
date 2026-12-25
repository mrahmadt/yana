import {
  GITHUB_FILTER_EVENTS,
  HOOK_FILTER_FIELDS,
  type HookFilter,
  HookFilterSchema,
  HookStandardSchema,
  type RoutineHook,
} from '@app/contracts';
import { saidOf } from '@app/text';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronLeft, Filter, KeyRound, Plus, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { Button, Field, Notice } from '../components/ui';
import { saidText } from '../i18n/said';
import { CopyField } from '../setup/step-remote';

type Caller = 'github' | 'standard' | 'key';
// A caller's setup, or the filter.
type View = Caller | 'filter';
type Flags = Partial<Pick<RoutineHook, 'hasKey' | 'hasGithub' | 'hasStandard' | 'filter'>>;
// An action gives the flags its confirmed write changed, so the dialog is right even if the refresh after it fails.
type Run = (action: () => Promise<Flags | undefined>) => Promise<boolean>;

// Which new items of a plugin start its task.
export function CheckFilter({
  path,
  userId,
  onSaved,
  onBusy,
}: {
  path: string;
  userId: string;
  onSaved: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const queryKey = ['routine-filter', userId, path];
  const filter = useQuery({
    queryKey,
    queryFn: () => api<{ filter: HookFilter | null }>('GET', `${path}/hook/filter`),
    networkMode: 'always',
    // The form keeps what the person types: it opens with the filter as it is now.
    gcTime: 0,
  });
  const [busy, setBusy] = useState(false);
  if (filter.isPending) return <Loading shape="rows" />;
  if (!filter.data)
    return (
      <Notice tone="error">
        {errorText(filter.error)}
        <Button onClick={() => void filter.refetch()}>{t('chat.tryAgain')}</Button>
      </Notice>
    );
  const run: Run = async (action) => {
    if (busy) return false;
    setBusy(true);
    onBusy(true);
    try {
      const flags = await action();
      if (flags) client.setQueryData(queryKey, { filter: flags.filter ?? null });
      return true;
    } finally {
      setBusy(false);
      onBusy(false);
      onSaved();
    }
  };
  return <HookFilterForm path={path} saved={filter.data.filter} github={false} busy={busy} run={run} items />;
}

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
  const [caller, setCaller] = useState<View | null>(null);
  const [returnTo, setReturnTo] = useState<View | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const buttons = useRef(new Map<View, HTMLButtonElement>());
  const ids = useId();
  const open = (next: View | null) => {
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
  const { url, reach, hasKey, hasGithub, hasStandard, filter } = hook.data;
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
          <ul className="routine-ideas-list">
            <li>
              <Button
                ref={(button) => {
                  if (button) buttons.current.set('filter', button);
                  else buttons.current.delete('filter');
                }}
                className="routine-idea"
                disabled={busy}
                aria-labelledby={`${ids}-filter`}
                aria-describedby={`${ids}-filter-hint ${ids}-filter-status`}
                onClick={() => open('filter')}
              >
                <span className="routine-caller-head">
                  <span className="routine-idea-title" id={`${ids}-filter`}>
                    <Filter size={16} aria-hidden="true" /> {t('routines.filter.title')}
                  </span>
                  <span className={filter ? 'pill done' : 'pill'} id={`${ids}-filter-status`}>
                    {filter && <Check size={12} aria-hidden="true" />}
                    {t(filter ? 'routines.filter.on' : 'routines.filter.off')}
                  </span>
                </span>
                <span className="supporting" id={`${ids}-filter-hint`}>
                  {t('routines.filter.listHint')}
                </span>
              </Button>
            </li>
          </ul>
        </>
      ) : (
        <>
          <div className="row">
            <Button disabled={busy} onClick={() => open(null)}>
              <ChevronLeft size={16} className="flip-rtl" aria-hidden="true" />
              {t('routines.connect.back')}
            </Button>
          </div>
          <h3 className="routine-view-title" ref={heading} tabIndex={-1}>
            {t(caller === 'filter' ? 'routines.filter.title' : `routines.connect.${caller}`)}
          </h3>
          {caller === 'filter' ? (
            <HookFilterForm path={path} saved={filter} github={hasGithub} busy={busy} run={run} />
          ) : (
            <>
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

const list = (text: string) =>
  text
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

// Only start when: words, fields and GitHub events. A request must match every part that is filled in.
function HookFilterForm({
  path,
  saved,
  github,
  busy,
  run,
  items,
}: {
  path: string;
  saved: HookFilter | null;
  github: boolean;
  busy: boolean;
  run: Run;
  // About the new items of a plugin instead of requests.
  items?: boolean;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const [words, setWords] = useState(saved?.words.join(', ') ?? '');
  const [fields, setFields] = useState(
    saved?.fields.map((field) => ({ path: field.path, values: field.values.join(', ') })) ?? [],
  );
  const [events, setEvents] = useState<string[]>(saved?.events ?? []);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<'saved' | 'removed' | null>(null);
  const [acting, setActing] = useState<'save' | 'remove' | null>(null);
  const send = (which: 'save' | 'remove', filter: HookFilter | null) =>
    run(async () => {
      setError(null);
      setDone(null);
      setActing(which);
      try {
        const result = await api<{ filter: HookFilter | null }>('PUT', `${path}/hook/filter`, { filter });
        setDone(result.filter ? 'saved' : 'removed');
        if (!result.filter) {
          setWords('');
          setFields([]);
          setEvents([]);
        }
        return { filter: result.filter };
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setActing(null);
      }
    });
  const save = () => {
    for (const [index, field] of fields.entries()) {
      if (!field.path.trim() && !list(field.values).length) continue;
      if (!field.path.trim()) return setError(t('routines.filter.missingPath', { n: index + 1 }));
      if (!list(field.values).length) return setError(t('routines.filter.missingValues', { n: index + 1 }));
    }
    const parsed = HookFilterSchema.safeParse({
      words: list(words),
      fields: fields
        .filter((field) => field.path.trim())
        .map((field) => ({ path: field.path.trim(), values: list(field.values) })),
      events: github ? events : (saved?.events ?? []),
    });
    if (!parsed.success) return setError(saidText(saidOf(parsed.error.issues[0]?.message ?? '')));
    void send('save', parsed.data);
  };
  const change = (index: number, part: 'path' | 'values', value: string) => {
    setDone(null);
    setFields((old) => old.map((field, n) => (n === index ? { ...field, [part]: value } : field)));
  };
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <p className="supporting">{t(items ? 'routines.plugin.filter.hint' : 'routines.filter.hint')}</p>
      <Field label={t('routines.filter.words')} hint={t('routines.filter.wordsHint')}>
        {(props) => (
          <input
            {...props}
            className="input"
            value={words}
            maxLength={4000}
            disabled={busy}
            onChange={(event) => {
              setDone(null);
              setWords(event.target.value);
            }}
          />
        )}
      </Field>
      <fieldset className="stack-8 routine-filter-fields" aria-describedby={`${ids}-fields-hint`}>
        <legend className="label">{t('routines.filter.fields')}</legend>
        <p className="supporting" id={`${ids}-fields-hint`}>
          {t(items ? 'routines.plugin.filter.fieldsHint' : 'routines.filter.fieldsHint')}
        </p>
        {fields.map((field, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity of their own and keep their order.
          <div key={index} className="routine-filter-field">
            <input
              className="input"
              aria-label={t('routines.filter.path', { n: index + 1 })}
              placeholder={items ? undefined : t('routines.filter.pathExample')}
              value={field.path}
              maxLength={200}
              disabled={busy}
              dir="ltr"
              onChange={(event) => change(index, 'path', event.target.value)}
            />
            <input
              className="input"
              aria-label={t('routines.filter.values', { n: index + 1 })}
              aria-describedby={`${ids}-values-hint`}
              placeholder={items ? undefined : t('routines.filter.valuesExample')}
              value={field.values}
              maxLength={4000}
              disabled={busy}
              onChange={(event) => change(index, 'values', event.target.value)}
            />
            <button
              type="button"
              className="icon-button"
              aria-label={t('routines.filter.removeField', { n: index + 1 })}
              title={t('routines.filter.removeField', { n: index + 1 })}
              disabled={busy}
              onClick={() => {
                setDone(null);
                setFields((old) => old.filter((_, n) => n !== index));
              }}
            >
              <Trash2 size={18} aria-hidden="true" />
            </button>
          </div>
        ))}
        {fields.length > 0 && (
          <p className="supporting" id={`${ids}-values-hint`}>
            {t('routines.filter.valuesHint')}
          </p>
        )}
        {fields.length < HOOK_FILTER_FIELDS && (
          <div className="row">
            <Button
              disabled={busy}
              onClick={() => {
                setDone(null);
                setFields((old) => [...old, { path: '', values: '' }]);
              }}
            >
              <Plus size={16} aria-hidden="true" />
              {t('routines.filter.addField')}
            </Button>
          </div>
        )}
      </fieldset>
      {github && (
        <fieldset className="stack-8 routine-filter-fields" aria-describedby={`${ids}-events-hint`}>
          <legend className="label">{t('routines.filter.events')}</legend>
          <p className="supporting" id={`${ids}-events-hint`}>
            {t('routines.filter.eventsHint')}
          </p>
          <div className="routine-filter-events">
            {GITHUB_FILTER_EVENTS.map((event) => (
              <label key={event} className="check">
                <input
                  type="checkbox"
                  checked={events.includes(event)}
                  disabled={busy}
                  onChange={(change) => {
                    setDone(null);
                    setEvents((old) =>
                      change.target.checked
                        ? GITHUB_FILTER_EVENTS.filter((name) => name === event || old.includes(name))
                        : old.filter((name) => name !== event),
                    );
                  }}
                />
                {t(`routines.filter.event.${event}`)}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {done && (
        <p className="supporting" role="status">
          {t(
            done === 'saved'
              ? 'routines.filter.saved'
              : items
                ? 'routines.plugin.filter.removed'
                : 'routines.filter.removed',
          )}
        </p>
      )}
      <div className="row">
        <Button type="submit" variant="primary" busy={acting === 'save'} disabled={busy}>
          {t('routines.filter.save')}
        </Button>
        {saved && (
          <Button
            variant="danger-outline"
            busy={acting === 'remove'}
            disabled={busy}
            onClick={() => void send('remove', null)}
          >
            <Trash2 size={16} aria-hidden="true" />
            {t('routines.filter.remove')}
          </Button>
        )}
      </div>
    </form>
  );
}
