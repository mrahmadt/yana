import {
  type ApiKeyInput,
  ApiKeyInputSchema,
  apiKeyProblems,
  VAULT_HEADERS,
  type VaultItem,
  type VaultList,
  type VaultProblems,
  type VaultSentAs,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronDown, Eye, EyeOff, KeyRound, Pencil, Plus, Search, Trash2, Vault, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation, useNavigate, useOutletContext, useParams } from 'react-router';
import { ApiError, api, errorText } from '../api';
import { Loading } from '../components/loading';
import { ConfirmDialog, Dialog, RowMenu } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { SettingsPage } from './settings-pages';
import type { ShellContext } from './shell';

// Every vault field: the browser's and the password managers' filling stays out.
const NO_FILL = {
  autoComplete: 'off',
  'data-1p-ignore': true,
  'data-lpignore': 'true',
  'data-bwignore': true,
  'data-form-type': 'other',
} as const;

type Flash = { notice: 'saved' | 'removed'; title: string };

export function VaultRoute() {
  const { me } = useOutletContext<ShellContext>();
  const { spaceId, itemId } = useParams();
  const space = me.spaces.find((item) => item.id === spaceId);
  if (!space) return <Navigate to="/" replace />;
  return <VaultPage key={space.id} spaceId={space.id} spaceName={space.name} itemId={itemId} />;
}

function VaultPage({ spaceId, spaceName, itemId }: { spaceId: string; spaceName: string; itemId?: string }) {
  const { t } = useTranslation();
  const path = `/api/spaces/${spaceId}/vault`;
  const base = `/settings/space/${spaceId}/vault`;
  const vault = useQuery({ queryKey: ['vault', spaceId], queryFn: () => api<VaultList>('GET', path) });
  const [editing, setEditing] = useState<VaultItem | 'new' | null>(null);
  const location = useLocation();
  const flash = (location.state as { flash?: Flash } | null)?.flash;

  const page = (children: ReactNode, action?: ReactNode) => (
    <SettingsPage
      group="space"
      groupName={spaceName}
      title={t('vault.title')}
      intro={t('vault.intro', { name: spaceName })}
      action={action}
    >
      {children}
    </SettingsPage>
  );

  if (vault.isPending) return page(<Loading shape="rows" label={t('vault.loading')} page />);
  if (!vault.data)
    return page(
      <Notice tone="error">
        <p>{t('vault.loadFailed')}</p>
        <div>
          <Button busy={vault.isFetching} onClick={() => void vault.refetch()}>
            {t('vault.tryAgain')}
          </Button>
        </div>
      </Notice>,
    );

  const { items, limit } = vault.data;
  const full = items.length >= limit;
  const form = editing && (
    <KeyForm path={path} spaceId={spaceId} item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
  );

  if (itemId) {
    const item = items.find((one) => one.id === itemId);
    return (
      <>
        <ItemPage
          item={item}
          path={path}
          base={base}
          spaceId={spaceId}
          spaceName={spaceName}
          flash={flash}
          onEdit={() => item && setEditing(item)}
        />
        {form}
      </>
    );
  }

  return (
    <>
      {page(
        <>
          {full ? (
            <Notice tone="warning">
              <p>{t('vault.full', { count: limit })}</p>
            </Notice>
          ) : (
            <Notice>
              <p>{t('vault.notYet')}</p>
            </Notice>
          )}
          {flash && (
            <Notice tone="success">
              <p>{t(flash.notice === 'saved' ? 'vault.saved' : 'vault.removed', { title: flash.title })}</p>
            </Notice>
          )}
          {items.length === 0 ? (
            <Empty onAdd={() => setEditing('new')} />
          ) : (
            <List items={items} base={base} path={path} spaceId={spaceId} onEdit={setEditing} />
          )}
          <Protects />
        </>,
        items.length > 0 && (
          <Button variant="primary" disabled={full} onClick={() => setEditing('new')}>
            <Plus size={16} aria-hidden="true" />
            {t('vault.add')}
          </Button>
        ),
      )}
      {form}
    </>
  );
}

function Empty({ onAdd }: { onAdd: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="vault-empty stack-8" role="status">
        <Vault className="vault-empty-icon" size={32} aria-hidden="true" />
        <h2>{t('vault.emptyTitle')}</h2>
        <p className="supporting">{t('vault.emptyText')}</p>
      </div>
      <ul className="vault-kinds">
        <li>
          <button type="button" className="pick-option vault-kind" onClick={onAdd}>
            <KeyRound size={20} aria-hidden="true" />
            <span className="tight">
              <span className="label">{t('vault.kinds.apiKey.one')}</span>
              <span className="supporting">{t('vault.kinds.apiKey.hint')}</span>
            </span>
          </button>
        </li>
      </ul>
    </>
  );
}

function Protects() {
  const { t } = useTranslation();
  return (
    <details className="vault-protects">
      <summary className="button tonal disclosure">
        {t('vault.protects.title')}
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <ul className="stack-8 vault-protects-list">
        <li>{t('vault.protects.sealed')}</li>
        <li>{t('vault.protects.names')}</li>
        <li>{t('vault.protects.private')}</li>
        <li>{t('vault.protects.erased')}</li>
        <li>{t('vault.protects.limits')}</li>
      </ul>
    </details>
  );
}

const matches = (item: VaultItem, query: string) =>
  [item.title, item.note, item.address].join('\n').toLowerCase().includes(query.trim().toLowerCase());

function List({
  items,
  base,
  path,
  spaceId,
  onEdit,
}: {
  items: VaultItem[];
  base: string;
  path: string;
  spaceId: string;
  onEdit: (item: VaultItem) => void;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [removing, setRemoving] = useState<VaultItem | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const shown = items.filter((item) => matches(item, search)).sort((a, b) => a.title.localeCompare(b.title));
  return (
    <>
      <Field label={t('vault.search')}>
        {(props) => (
          <div className="saved-search">
            <Search className="saved-search-icon" size={18} aria-hidden="true" />
            <input
              {...props}
              {...NO_FILL}
              ref={input}
              type="search"
              className="input"
              placeholder={t('vault.searchHint')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {search && (
              <button
                type="button"
                className="icon-button"
                aria-label={t('vault.clearSearch')}
                title={t('vault.clearSearch')}
                onClick={() => {
                  setSearch('');
                  input.current?.focus();
                }}
              >
                <X size={18} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </Field>
      {shown.length === 0 ? (
        <div className="vault-empty stack-8" role="status">
          <h2>{t('vault.noMatches')}</h2>
          <p className="supporting">{t('vault.noMatchesHint')}</p>
        </div>
      ) : (
        <section className="stack-8">
          <h2 className="vault-group">
            {t('vault.kinds.apiKey.many')} <span className="supporting">{shown.length}</span>
          </h2>
          <ul className="list vault-list">
            {shown.map((item) => (
              <li key={item.id}>
                <Link className="vault-row" to={`${base}/${item.id}`}>
                  <span className="vault-icon">
                    <KeyRound size={18} aria-hidden="true" />
                  </span>
                  <span className="vault-row-text">
                    <span className="label">
                      <bdi>{item.title}</bdi>
                    </span>
                    <span className="supporting">
                      {t('vault.keyDetail', { address: hostOf(item.address), hint: item.hint })}
                    </span>
                  </span>
                </Link>
                <RowMenu
                  label={t('vault.more', { title: item.title })}
                  items={[
                    {
                      label: t('vault.edit'),
                      icon: <Pencil size={16} aria-hidden="true" />,
                      onSelect: () => onEdit(item),
                    },
                    {
                      label: t('vault.remove'),
                      icon: <Trash2 size={16} aria-hidden="true" />,
                      danger: true,
                      onSelect: () => setRemoving(item),
                    },
                  ]}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      <Remove item={removing} path={path} spaceId={spaceId} onClose={() => setRemoving(null)} />
    </>
  );
}

const hostOf = (address: string) => URL.parse(address)?.host ?? address;

function ItemPage({
  item,
  path,
  base,
  spaceId,
  spaceName,
  flash,
  onEdit,
}: {
  item: VaultItem | undefined;
  path: string;
  base: string;
  spaceId: string;
  spaceName: string;
  flash?: Flash;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [removing, setRemoving] = useState(false);
  const back = (
    <div className="row">
      <Link className="icon-button" to={base} aria-label={t('vault.back')} title={t('vault.back')}>
        <ArrowLeft size={18} className="flip-rtl" aria-hidden="true" />
      </Link>
      <span className="supporting">{t('vault.title')}</span>
    </div>
  );
  if (!item)
    return (
      <div className="page stack-24 vault-page">
        {back}
        <p>{t('vault.missing')}</p>
      </div>
    );
  const sent =
    item.sentAs === 'bearer'
      ? t('vault.sent.bearer')
      : item.sentAs === 'header'
        ? t('vault.sent.header', { name: item.headerName ?? '' })
        : t('vault.sent.basic', { name: item.basicUser ?? '' });
  return (
    <div className="page stack-24 vault-page">
      {back}
      <div className="stack-8">
        <span className="scope">
          <KeyRound size={14} aria-hidden="true" />
          {t('vault.kinds.apiKey.one')} · {spaceName}
        </span>
        <div className="row spread">
          <h1 dir="auto">{item.title}</h1>
          <Button onClick={onEdit}>
            <Pencil size={16} aria-hidden="true" />
            {t('vault.edit')}
          </Button>
        </div>
        {item.note && <p dir="auto">{item.note}</p>}
      </div>
      {flash?.notice === 'saved' && (
        <Notice tone="success">
          <p>{t('vault.saved', { title: flash.title })}</p>
        </Notice>
      )}
      <section className="stack-8">
        <h2>{t('vault.details')}</h2>
        <dl className="vault-fields">
          <Detail label={t('vault.fields.address')} mono>
            {item.address}
          </Detail>
          <Detail label={t('vault.fields.key')} mono masked>
            {t('vault.masked', { hint: item.hint })}
          </Detail>
          <Detail label={t('vault.fields.sent')}>{sent}</Detail>
          {item.headers.map(([name, value]) => (
            <Detail key={name} label={t('vault.fields.header', { name })} mono>
              {value}
            </Detail>
          ))}
        </dl>
        <p className="supporting">{t('vault.showLater')}</p>
      </section>
      <footer className="delete-row">
        <span />
        <Button variant="danger-outline" onClick={() => setRemoving(true)}>
          <Trash2 size={16} aria-hidden="true" />
          {t('vault.remove')}
        </Button>
      </footer>
      <Remove
        item={removing ? item : null}
        path={path}
        spaceId={spaceId}
        onClose={() => setRemoving(false)}
        onRemoved={() => navigate(base, { replace: true, state: { flash: { notice: 'removed', title: item.title } } })}
      />
    </div>
  );
}

function Detail({
  label,
  mono,
  masked,
  children,
}: {
  label: string;
  mono?: boolean;
  masked?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="vault-field">
      <dt className="label">{label}</dt>
      <dd>
        <span className={`vault-value${mono ? ' vault-mono' : ''}${masked ? ' masked' : ''}`} dir="auto">
          {children}
        </span>
      </dd>
    </div>
  );
}

function Remove({
  item,
  path,
  spaceId,
  onClose,
  onRemoved,
}: {
  item: VaultItem | null;
  path: string;
  spaceId: string;
  onClose: () => void;
  onRemoved?: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    if (!item) return;
    setBusy(true);
    setError(null);
    try {
      await api('DELETE', `${path}/${item.id}`).catch((cause) => {
        // Already gone counts as removed.
        if (!(cause instanceof ApiError && cause.status === 404)) throw cause;
      });
      onRemoved?.();
      await queryClient.invalidateQueries({ queryKey: ['vault', spaceId] });
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ConfirmDialog
      open={item !== null}
      title={t('vault.removeTitle', { title: item?.title ?? '' })}
      body={
        <>
          <p>{t('vault.removeBody')}</p>
          {error && <Notice tone="error">{error}</Notice>}
        </>
      }
      confirmLabel={t('vault.remove')}
      busy={busy}
      onClose={onClose}
      onConfirm={() => void remove()}
    />
  );
}

type Draft = {
  title: string;
  note: string;
  address: string;
  key: string;
  sentAs: VaultSentAs;
  headerName: string;
  basicUser: string;
  headers: [string, string][];
};

function KeyForm({
  path,
  spaceId,
  item,
  onClose,
}: {
  path: string;
  spaceId: string;
  item: VaultItem | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const ids = useId();
  const [draft, setDraft] = useState<Draft>({
    title: item?.title ?? '',
    note: item?.note ?? '',
    address: item?.address ?? '',
    key: '',
    sentAs: item?.sentAs ?? 'bearer',
    headerName: item?.headerName ?? '',
    basicUser: item?.basicUser ?? '',
    headers: item?.headers.map(([name, value]) => [name, value] as [string, string]) ?? [],
  });
  const [problems, setProblems] = useState<VaultProblems>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [peek, setPeek] = useState(false);
  const set = (change: Partial<Draft>) => setDraft((old) => ({ ...old, ...change }));
  const problem = (field: keyof VaultProblems) => (problems[field] ? t(`vault.problems.${problems[field]}`) : null);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const body: ApiKeyInput = {
      title: draft.title,
      note: draft.note,
      address: draft.address,
      ...(draft.key ? { key: draft.key } : {}),
      sentAs: draft.sentAs,
      headerName: draft.sentAs === 'header' ? draft.headerName : null,
      basicUser: draft.sentAs === 'basic' ? draft.basicUser : null,
      headers: draft.headers.filter(([name, value]) => name.trim() || value.trim()),
    };
    const found = apiKeyProblems(ApiKeyInputSchema.parse(body), item !== null);
    setProblems(found);
    setFailed(null);
    if (Object.keys(found).length) {
      document.getElementById(`${ids}-${Object.keys(found)[0]}`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const saved = item
        ? await api<VaultItem>('PATCH', `${path}/${item.id}`, body)
        : await api<VaultItem>('POST', path, body);
      await queryClient.invalidateQueries({ queryKey: ['vault', spaceId] });
      onClose();
      navigate(location.pathname, { replace: true, state: { flash: { notice: 'saved', title: saved.title } } });
    } catch (cause) {
      setFailed(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const id = (field: string) => `${ids}-${field}`;
  const described = (field: keyof VaultProblems, hint = true) =>
    [hint ? `${id(field)}-hint` : '', problems[field] ? `${id(field)}-error` : ''].filter(Boolean).join(' ') ||
    undefined;
  const fieldError = (field: keyof VaultProblems) =>
    problems[field] && (
      <p id={`${id(field)}-error`} className="field-error">
        {problem(field)}
      </p>
    );

  return (
    <Dialog
      open
      busy={busy}
      title={item ? t('vault.form.editTitle', { title: item.title }) : t('vault.form.addTitle')}
      onClose={onClose}
    >
      <form className="stack vault-form" onSubmit={save} noValidate autoComplete="off">
        {failed && <Notice tone="error">{failed}</Notice>}
        <div className="field">
          <label className="label" htmlFor={id('title')}>
            {t('vault.form.title')}
          </label>
          <input
            id={id('title')}
            className="input"
            dir="auto"
            {...NO_FILL}
            value={draft.title}
            aria-invalid={problems.title ? true : undefined}
            aria-describedby={described('title')}
            onChange={(event) => set({ title: event.target.value })}
          />
          <p id={`${id('title')}-hint`} className="supporting">
            {t('vault.form.titleHint')}
          </p>
          {fieldError('title')}
        </div>
        <div className="field">
          <label className="label" htmlFor={id('address')}>
            {t('vault.form.address')}
          </label>
          <input
            id={id('address')}
            className="input vault-mono"
            type="url"
            inputMode="url"
            dir="ltr"
            {...NO_FILL}
            placeholder={t('vault.form.addressPlaceholder')}
            value={draft.address}
            aria-invalid={problems.address ? true : undefined}
            aria-describedby={described('address')}
            onChange={(event) => set({ address: event.target.value })}
          />
          <p id={`${id('address')}-hint`} className="supporting">
            {t('vault.form.addressHint')}
          </p>
          {fieldError('address')}
        </div>
        <div className="field">
          <label className="label" htmlFor={id('key')}>
            {item ? t('vault.form.keyKeep') : t('vault.form.key')}
          </label>
          <div className="vault-secret-input">
            <input
              id={id('key')}
              className="input vault-mono"
              type={peek ? 'text' : 'password'}
              dir="ltr"
              {...NO_FILL}
              spellCheck={false}
              value={draft.key}
              aria-invalid={problems.key ? true : undefined}
              aria-describedby={described('key')}
              onChange={(event) => set({ key: event.target.value })}
            />
            <button
              type="button"
              className="icon-button"
              aria-label={peek ? t('vault.form.hide') : t('vault.form.peek')}
              title={peek ? t('vault.form.hide') : t('vault.form.peek')}
              aria-pressed={peek}
              onClick={() => setPeek(!peek)}
            >
              {peek ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>
          </div>
          <p id={`${id('key')}-hint`} className="supporting">
            {item ? t('vault.form.keyKeepHint', { hint: item.hint }) : t('vault.form.keyHint')}
          </p>
          {fieldError('key')}
        </div>
        <fieldset className="plain-fieldset stack-8">
          <legend className="label">{t('vault.form.sentAs')}</legend>
          {(['bearer', 'header', 'basic'] as const).map((way) => (
            <label key={way} className="choice">
              <input
                type="radio"
                name={id('sent')}
                value={way}
                checked={draft.sentAs === way}
                onChange={() => set({ sentAs: way })}
              />
              <span className="tight">
                <span className="label">{t(`vault.form.${way}`)}</span>
                <span className="supporting">{t(`vault.form.${way}Hint`)}</span>
              </span>
            </label>
          ))}
          {draft.sentAs === 'header' && (
            <div className="field">
              <label className="label" htmlFor={id('headerName')}>
                {t('vault.form.headerName')}
              </label>
              <input
                id={id('headerName')}
                className="input vault-mono"
                dir="ltr"
                {...NO_FILL}
                placeholder={t('vault.form.headerNamePlaceholder')}
                value={draft.headerName}
                aria-invalid={problems.headerName ? true : undefined}
                aria-describedby={described('headerName', false)}
                onChange={(event) => set({ headerName: event.target.value })}
              />
              {fieldError('headerName')}
            </div>
          )}
          {draft.sentAs === 'basic' && (
            <div className="field">
              <label className="label" htmlFor={id('basicUser')}>
                {t('vault.form.basicUser')}
              </label>
              <input
                id={id('basicUser')}
                className="input"
                dir="ltr"
                {...NO_FILL}
                value={draft.basicUser}
                aria-invalid={problems.basicUser ? true : undefined}
                aria-describedby={described('basicUser', false)}
                onChange={(event) => set({ basicUser: event.target.value })}
              />
              {fieldError('basicUser')}
            </div>
          )}
        </fieldset>
        <fieldset className="plain-fieldset stack-8">
          <legend className="label">
            {t('vault.form.headers')} <span className="supporting">{t('vault.form.optional')}</span>
          </legend>
          <p id={`${id('headers')}-hint`} className="supporting">
            {t('vault.form.headersHint')}
          </p>
          {draft.headers.map(([name, value], n) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place.
            <div key={n} className="vault-pair">
              <input
                className="input vault-mono"
                dir="ltr"
                {...NO_FILL}
                aria-label={t('vault.form.headerNameN', { n: n + 1 })}
                placeholder={t('vault.form.name')}
                value={name}
                aria-invalid={problems.headers ? true : undefined}
                onChange={(event) =>
                  set({ headers: draft.headers.map((row, k) => (k === n ? [event.target.value, row[1]] : row)) })
                }
              />
              <input
                className="input vault-mono"
                dir="ltr"
                {...NO_FILL}
                aria-label={t('vault.form.headerValueN', { n: n + 1 })}
                placeholder={t('vault.form.value')}
                value={value}
                aria-invalid={problems.headers ? true : undefined}
                onChange={(event) =>
                  set({ headers: draft.headers.map((row, k) => (k === n ? [row[0], event.target.value] : row)) })
                }
              />
              <button
                type="button"
                className="icon-button"
                aria-label={t('vault.form.removeHeader', { n: n + 1 })}
                title={t('vault.form.removeHeader', { n: n + 1 })}
                onClick={() => set({ headers: draft.headers.filter((_, k) => k !== n) })}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          ))}
          {fieldError('headers')}
          <div>
            <Button
              variant="tonal"
              disabled={draft.headers.length >= VAULT_HEADERS}
              onClick={() => set({ headers: [...draft.headers, ['', '']] })}
            >
              <Plus size={16} aria-hidden="true" />
              {t('vault.form.addHeader')}
            </Button>
          </div>
        </fieldset>
        <Field label={t('vault.form.note')} hint={t('vault.form.noteHint')}>
          {(props) => (
            <textarea
              {...props}
              {...NO_FILL}
              className="textarea"
              rows={2}
              dir="auto"
              maxLength={1000}
              value={draft.note}
              onChange={(event) => set({ note: event.target.value })}
            />
          )}
        </Field>
        <div className="row spread vault-foot">
          <button type="button" className="button quiet" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <Button type="submit" variant="primary" busy={busy}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
