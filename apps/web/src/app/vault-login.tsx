import {
  type LoginInput,
  LoginInputSchema,
  type LoginItem,
  loginProblems,
  VAULT_FIELDS,
  VAULT_MORE_ADDRESSES,
  type VaultItem,
  type VaultProblems,
} from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, Plus, X } from 'lucide-react';
import { type FormEvent, type InputHTMLAttributes, type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { api, errorText } from '../api';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { Detail, NO_FILL, SecretDetail } from './vault-parts';

// A login: a website's user name and password, the other sites where it works, and more fields the site asks for.

export function LoginDetails({ item, path }: { item: LoginItem; path: string }) {
  const { t } = useTranslation();
  return (
    <>
      <Detail label={t('vault.login.website')} mono copy={item.address}>
        {item.address}
      </Detail>
      {item.more.length > 0 && (
        <Detail label={t('vault.login.alsoOn')} mono>
          {item.more.map((address) => (
            <span key={address} className="vault-line">
              {address}
            </span>
          ))}
        </Detail>
      )}
      {item.username && (
        <Detail label={t('vault.login.username')} copy={item.username}>
          {item.username}
        </Detail>
      )}
      <SecretDetail
        label={t('vault.login.password')}
        what={t('vault.login.thePassword')}
        mask={t('vault.login.masked')}
        item={item}
        path={path}
      />
      {item.fields.map((field) =>
        field.secret ? (
          <SecretDetail
            key={field.id}
            label={field.label}
            what={field.label}
            mask={t('vault.login.masked')}
            item={item}
            path={path}
            field={field.id}
          />
        ) : (
          <Detail key={field.id} label={field.label} copy={field.value ?? ''}>
            {field.value}
          </Detail>
        ),
      )}
    </>
  );
}

type FieldDraft = { id?: string; label: string; value: string; secret: boolean };
type Draft = {
  title: string;
  note: string;
  address: string;
  more: string[];
  username: string;
  password: string;
  fields: FieldDraft[];
};

export function LoginForm({
  path,
  spaceId,
  item,
  onClose,
}: {
  path: string;
  spaceId: string;
  item: LoginItem | null;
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
    more: item?.more ?? [],
    username: item?.username ?? '',
    password: '',
    // A hidden field's value is never sent back: empty means keep it.
    fields: item?.fields.map((field) => ({ ...field, value: field.value ?? '' })) ?? [],
  });
  const [problems, setProblems] = useState<VaultProblems>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [peek, setPeek] = useState(false);
  const set = (change: Partial<Draft>) => setDraft((old) => ({ ...old, ...change }));
  const setField = (n: number, change: Partial<FieldDraft>) =>
    set({ fields: draft.fields.map((field, k) => (k === n ? { ...field, ...change } : field)) });
  const saved = item ? item.fields.filter((field) => field.secret).map((field) => field.id) : null;
  const id = (field: string) => `${ids}-${field}`;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const body: LoginInput = {
      title: draft.title,
      note: draft.note,
      address: draft.address,
      more: draft.more.filter((address) => address.trim()),
      username: draft.username,
      ...(draft.password ? { password: draft.password } : {}),
      fields: draft.fields.filter((field) => field.id || field.label.trim() || field.value.trim()),
    };
    const found = loginProblems(LoginInputSchema.parse(body), saved);
    setProblems(found);
    setFailed(null);
    if (Object.keys(found).length) {
      document.getElementById(id(Object.keys(found)[0] ?? ''))?.focus();
      return;
    }
    setBusy(true);
    try {
      const done = item
        ? await api<VaultItem>('PATCH', `${path}/${item.id}`, body)
        : await api<VaultItem>('POST', path, { kind: 'login', ...body });
      await queryClient.invalidateQueries({ queryKey: ['vault', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['vault-history', done.id] });
      onClose();
      navigate(location.pathname, { replace: true, state: { flash: { notice: 'saved', title: done.title } } });
    } catch (cause) {
      setFailed(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const error = (field: keyof VaultProblems) =>
    problems[field] && (
      <p id={`${id(field)}-error`} className="field-error">
        {t(`vault.problems.${problems[field]}`)}
      </p>
    );
  const described = (field: keyof VaultProblems, hint: boolean) =>
    [hint ? `${id(field)}-hint` : '', problems[field] ? `${id(field)}-error` : ''].filter(Boolean).join(' ') ||
    undefined;
  const textField = (
    field: 'title' | 'address' | 'username',
    label: string,
    hint: string | null,
    input: InputHTMLAttributes<HTMLInputElement>,
  ) => {
    const key = field === 'username' ? null : field;
    return (
      <div className="field">
        <label className="label" htmlFor={id(field)}>
          {label}
        </label>
        <input
          id={id(field)}
          className="input"
          {...NO_FILL}
          {...input}
          value={draft[field]}
          aria-invalid={key && problems[key] ? true : undefined}
          aria-describedby={key ? described(key, Boolean(hint)) : undefined}
          onChange={(event) => set({ [field]: event.target.value })}
        />
        {hint && (
          <p id={`${id(field)}-hint`} className="supporting">
            {hint}
          </p>
        )}
        {key && error(key)}
      </div>
    );
  };

  return (
    <Dialog
      open
      busy={busy}
      title={item ? t('vault.form.editTitle', { title: item.title }) : t('vault.login.addTitle')}
      onClose={onClose}
    >
      <form className="stack vault-form" onSubmit={save} noValidate autoComplete="off">
        {failed && <Notice tone="error">{failed}</Notice>}
        {textField('title', t('vault.form.title'), t('vault.login.titleHint'), { dir: 'auto' })}
        {textField('address', t('vault.login.website'), t('vault.login.websiteHint'), {
          type: 'url',
          inputMode: 'url',
          dir: 'ltr',
          className: 'input vault-mono',
          placeholder: t('vault.login.websitePlaceholder'),
        })}
        <fieldset className="plain-fieldset stack-8">
          <legend className="label">
            {t('vault.login.alsoOn')} <span className="supporting">{t('vault.form.optional')}</span>
          </legend>
          {draft.more.map((address, n) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place.
            <div key={n} className="vault-pair one">
              <input
                id={n === 0 ? id('more') : undefined}
                className="input vault-mono"
                type="url"
                inputMode="url"
                dir="ltr"
                {...NO_FILL}
                aria-label={t('vault.login.otherAddressN', { n: n + 1 })}
                value={address}
                aria-invalid={problems.more ? true : undefined}
                onChange={(event) => set({ more: draft.more.map((one, k) => (k === n ? event.target.value : one)) })}
              />
              <button
                type="button"
                className="icon-button"
                aria-label={t('vault.login.removeAddress', { n: n + 1 })}
                title={t('vault.login.removeAddress', { n: n + 1 })}
                onClick={() => set({ more: draft.more.filter((_, k) => k !== n) })}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          ))}
          {error('more')}
          <div>
            <Button
              variant="tonal"
              disabled={draft.more.length >= VAULT_MORE_ADDRESSES}
              onClick={() => set({ more: [...draft.more, ''] })}
            >
              <Plus size={16} aria-hidden="true" />
              {t('vault.login.addAddress')}
            </Button>
          </div>
        </fieldset>
        {textField('username', t('vault.login.username'), null, { dir: 'ltr', spellCheck: false })}
        <div className="field">
          <label className="label" htmlFor={id('password')}>
            {item ? t('vault.login.passwordKeep') : t('vault.login.password')}
          </label>
          <div className="vault-secret-input">
            <input
              id={id('password')}
              className="input vault-mono"
              type={peek ? 'text' : 'password'}
              dir="ltr"
              {...NO_FILL}
              spellCheck={false}
              value={draft.password}
              aria-invalid={problems.password ? true : undefined}
              aria-describedby={described('password', Boolean(item))}
              onChange={(event) => set({ password: event.target.value })}
            />
            <PeekButton peek={peek} onToggle={() => setPeek(!peek)} />
          </div>
          {item && (
            <p id={`${id('password')}-hint`} className="supporting">
              {t('vault.login.passwordKeepHint')}
            </p>
          )}
          {error('password')}
        </div>
        <fieldset className="plain-fieldset stack-8">
          <legend className="label">
            {t('vault.login.fields')} <span className="supporting">{t('vault.form.optional')}</span>
          </legend>
          <p className="supporting">{t('vault.login.fieldsHint')}</p>
          {draft.fields.map((field, n) => {
            const keeps = field.secret && field.id && saved?.includes(field.id);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place.
              <div key={n} className="stack-8">
                <div className="vault-pair">
                  <input
                    id={n === 0 ? id('fields') : undefined}
                    className="input"
                    dir="auto"
                    {...NO_FILL}
                    aria-label={t('vault.login.fieldLabelN', { n: n + 1 })}
                    placeholder={t('vault.login.label')}
                    value={field.label}
                    aria-invalid={problems.fields ? true : undefined}
                    onChange={(event) => setField(n, { label: event.target.value })}
                  />
                  <input
                    className="input"
                    type={field.secret ? 'password' : 'text'}
                    dir="auto"
                    {...NO_FILL}
                    aria-label={t('vault.login.fieldValueN', { n: n + 1 })}
                    placeholder={keeps ? t('vault.login.keepValue') : t('vault.form.value')}
                    value={field.value}
                    aria-invalid={problems.fields ? true : undefined}
                    onChange={(event) => setField(n, { value: event.target.value })}
                  />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('vault.login.removeField', { n: n + 1 })}
                    title={t('vault.login.removeField', { n: n + 1 })}
                    onClick={() => set({ fields: draft.fields.filter((_, k) => k !== n) })}
                  >
                    <X size={18} aria-hidden="true" />
                  </button>
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={field.secret}
                    onChange={(event) => setField(n, { secret: event.target.checked })}
                  />
                  {t('vault.login.hideValue')}
                </label>
              </div>
            );
          })}
          {error('fields')}
          <div>
            <Button
              variant="tonal"
              disabled={draft.fields.length >= VAULT_FIELDS}
              onClick={() => set({ fields: [...draft.fields, { label: '', value: '', secret: false }] })}
            >
              <Plus size={16} aria-hidden="true" />
              {t('vault.login.addField')}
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

function PeekButton({ peek, onToggle }: { peek: boolean; onToggle: () => void }): ReactNode {
  const { t } = useTranslation();
  const label = peek ? t('vault.form.hide') : t('vault.form.peek');
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={label}
      title={label}
      aria-pressed={peek}
      onClick={onToggle}
    >
      {peek ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
    </button>
  );
}
