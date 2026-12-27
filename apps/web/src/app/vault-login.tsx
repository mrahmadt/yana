import {
  type LoginInput,
  LoginInputSchema,
  type LoginItem,
  loginProblems,
  parseTotp,
  VAULT_FIELDS,
  VAULT_MORE_ADDRESSES,
  type VaultItem,
  type VaultProblems,
  type VaultValue,
} from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Copy, Eye, EyeOff, Plus, QrCode, X } from 'lucide-react';
import { type FormEvent, type InputHTMLAttributes, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { ApiError, api, errorText } from '../api';
import { copyText } from '../chat/clipboard';
import { MoreOptions } from '../components/more-options';
import { Dialog } from '../components/overlay';
import { Button, Notice } from '../components/ui';
import { Foot, Note, TextField } from './vault-card';
import { ExpiresField } from './vault-copy';
import {
  ConfirmItsYou,
  Detail,
  HttpWarning,
  KindTile,
  NO_FILL,
  SecretDetail,
  showProblems,
  siteName,
  useHttpWarning,
  useName,
  useVaultLock,
  VaultPromise,
} from './vault-parts';

// An address without its https://, which every one here has.
export const bare = (address: string) => address.replace(/^https:\/\//, '').replace(/\/$/, '');

// A login: a website's user name and password, the other sites where it works, and more fields the site asks for.

export function LoginDetails({ item, path }: { item: LoginItem; path: string }) {
  const { t } = useTranslation();
  return (
    <>
      <Detail label={t('vault.login.website')} copy={item.address} link={item.address}>
        {bare(item.address)}
      </Detail>
      {item.more.length > 0 && (
        <Detail label={t('vault.login.alsoOn')}>
          {item.more.map((address) => (
            <span key={address} className="vault-line">
              {bare(address)}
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
      {item.totp && <TotpDetail item={item} path={path} />}
      {item.backup > 0 && (
        <SecretDetail
          label={t('vault.login.backup')}
          what={t('vault.login.theBackup')}
          mask={t('vault.login.backupCount', { count: item.backup })}
          maskInWords
          item={item}
          path={path}
          field="backup"
        />
      )}
    </>
  );
}

type FieldDraft = { id?: string; label: string; value: string; secret: boolean };
type Draft = {
  note: string;
  address: string;
  more: string[];
  username: string;
  password: string;
  fields: FieldDraft[];
  totp: string;
  backup: string;
  clear: ('totp' | 'backup')[];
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
  const [expires, setExpires] = useState(item?.expires ?? '');
  const [draft, setDraft] = useState<Draft>({
    note: item?.note ?? '',
    address: item?.address ?? '',
    more: item?.more ?? [],
    username: item?.username ?? '',
    password: '',
    // A hidden field's value is never sent back: empty means keep it.
    fields: item?.fields.map((field) => ({ ...field, value: field.value ?? '' })) ?? [],
    totp: '',
    backup: '',
    clear: [],
  });
  const name = useName(item, siteName(draft.address));
  const picture = useRef<HTMLInputElement>(null);
  const [qr, setQr] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [peekTotp, setPeekTotp] = useState(false);
  const toggleClear = (what: 'totp' | 'backup', on: boolean) =>
    set({ clear: on ? [...draft.clear, what] : draft.clear.filter((one) => one !== what) });
  const pickPicture = async (file: File | undefined) => {
    if (!file) return;
    setQr(null);
    const text = await readQr(file).catch(() => null);
    if (text && parseTotp(text)) {
      set({ totp: text });
      setPeekTotp(false);
      setProblems(({ totp: _, ...others }) => others);
      setQr({ tone: 'success', text: t('vault.login.qrRead') });
    } else setQr({ tone: 'error', text: t('vault.login.qrNone') });
  };
  const [problems, setProblems] = useState<VaultProblems>({});
  const http = useHttpWarning(draft, item ? [item.address, ...item.more] : []);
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
      title: name.saved,
      note: draft.note,
      address: draft.address,
      more: draft.more.filter((address) => address.trim()),
      username: draft.username,
      ...(draft.password ? { password: draft.password } : {}),
      fields: draft.fields.filter((field) => field.id || field.label.trim() || field.value.trim()),
      ...(draft.totp.trim() ? { totp: draft.totp } : {}),
      ...(draft.backup.trim() ? { backup: draft.backup } : {}),
      clear: draft.clear,
      unencrypted: http.accepted,
    };
    const found = loginProblems(LoginInputSchema.parse(body), saved);
    // The name comes from the website: one problem, not two.
    if (found.address) delete found.title;
    setFailed(null);
    if (found.address === 'addressUnencrypted') {
      setProblems({});
      return http.warn();
    }
    if (Object.keys(found).length) return showProblems(event.currentTarget, () => setProblems(found));
    setProblems(found);
    setBusy(true);
    try {
      const done = item
        ? await api<VaultItem>('PATCH', `${path}/${item.id}`, { ...body, expires: expires || null })
        : await api<VaultItem>('POST', path, { kind: 'login', ...body, expires: expires || null });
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
    field: 'address' | 'username',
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
      icon={<KindTile kind="login" />}
      title={item ? t('vault.form.editTitle', { title: item.title }) : t('vault.login.addTitle')}
      onClose={onClose}
    >
      <form className="stack vault-form" onSubmit={save} noValidate autoComplete="off">
        {failed && <Notice tone="error">{failed}</Notice>}
        {textField('address', t('vault.login.website'), t('vault.login.websiteHint'), {
          type: 'url',
          inputMode: 'url',
          dir: 'ltr',
          placeholder: t('vault.login.websitePlaceholder'),
        })}
        <div className="vault-two">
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
        </div>
        <TextField
          id={id('title')}
          label={t('vault.form.title')}
          hint={t('vault.login.titleHint')}
          problem={problems.title ? t(`vault.problems.${problems.title}`) : null}
          value={name.shown}
          onChange={name.set}
          input={{ placeholder: name.saved || t('vault.login.titleFrom') }}
        />
        <MoreOptions
          what={t('vault.login.more')}
          startOpen={Boolean(
            item && (item.more.length || item.fields.length || item.totp || item.backup || item.note || item.expires),
          )}
          problems={problems}
          fields={['more', 'fields', 'totp', 'backup']}
        >
          <fieldset className="plain-fieldset stack-8">
            <legend className="label">{t('vault.login.alsoOn')}</legend>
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
          <fieldset className="plain-fieldset stack-8">
            <legend className="label">{t('vault.login.fields')}</legend>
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
          <fieldset className="plain-fieldset stack-8">
            <legend className="label">{t('vault.login.twoStep')}</legend>
            <div className="field">
              <label className="label" htmlFor={id('totp')}>
                {t('vault.login.totp')}
              </label>
              <div className="vault-secret-input">
                <input
                  id={id('totp')}
                  className="input vault-mono"
                  type={peekTotp ? 'text' : 'password'}
                  dir={item?.totp && !draft.totp ? 'auto' : 'ltr'}
                  {...NO_FILL}
                  spellCheck={false}
                  placeholder={item?.totp ? t('vault.login.keepValue') : t('vault.login.totpPlaceholder')}
                  value={draft.totp}
                  disabled={draft.clear.includes('totp')}
                  aria-invalid={problems.totp ? true : undefined}
                  aria-describedby={described('totp', true)}
                  onChange={(event) => set({ totp: event.target.value })}
                />
                <PeekButton peek={peekTotp} onToggle={() => setPeekTotp(!peekTotp)} />
              </div>
              <p id={`${id('totp')}-hint`} className="supporting">
                {t('vault.login.totpHint')}
              </p>
              {error('totp')}
            </div>
            <div>
              <Button variant="tonal" onClick={() => picture.current?.click()}>
                <QrCode size={16} aria-hidden="true" />
                {t('vault.login.qr')}
              </Button>
              <input
                ref={picture}
                type="file"
                accept="image/*"
                hidden
                onChange={(event) => {
                  void pickPicture(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
            </div>
            {qr && (
              <Notice tone={qr.tone}>
                <p>{qr.text}</p>
              </Notice>
            )}
            {item?.totp && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={draft.clear.includes('totp')}
                  onChange={(event) => toggleClear('totp', event.target.checked)}
                />
                {t('vault.login.removeTotp')}
              </label>
            )}
            <div className="field">
              <label className="label" htmlFor={id('backup')}>
                {t('vault.login.backup')}
              </label>
              <textarea
                id={id('backup')}
                className="textarea vault-mono"
                rows={3}
                dir={item?.backup && !draft.backup ? 'auto' : 'ltr'}
                {...NO_FILL}
                spellCheck={false}
                placeholder={item?.backup ? t('vault.login.backupKeep', { count: item.backup }) : undefined}
                value={draft.backup}
                disabled={draft.clear.includes('backup')}
                aria-invalid={problems.backup ? true : undefined}
                aria-describedby={described('backup', true)}
                onChange={(event) => set({ backup: event.target.value })}
              />
              <p id={`${id('backup')}-hint`} className="supporting">
                {t('vault.login.backupHint')}
              </p>
              {error('backup')}
            </div>
            {item && item.backup > 0 && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={draft.clear.includes('backup')}
                  onChange={(event) => toggleClear('backup', event.target.checked)}
                />
                {t('vault.login.removeBackup')}
              </label>
            )}
          </fieldset>
          <Note value={draft.note} onChange={(note) => set({ note })} />
          <ExpiresField value={expires} onChange={setExpires} />
        </MoreOptions>
        <VaultPromise>{t('vault.login.promise')}</VaultPromise>
        {http.shown && <HttpWarning />}
        <Foot busy={busy} anyway={http.shown} onClose={onClose} />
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

// The current authenticator code, made by the server after Confirm it's you, renewed while it is shown.
function TotpDetail({ item, path }: { item: LoginItem; path: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const lock = useVaultLock();
  const [shown, setShown] = useState<{ code: string; until: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [confirming, setConfirming] = useState<'show' | 'copy' | null>(null);
  const [said, setSaid] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const open = lock.open;

  const run = async (purpose: 'show' | 'copy', again = false) => {
    setBusy(true);
    if (!again) setSaid(null);
    try {
      const { value, left = 30 } = await api<VaultValue>('POST', `${path}/${item.id}/value`, {
        for: purpose,
        field: 'totp',
        again,
      });
      if (!again) void queryClient.invalidateQueries({ queryKey: ['vault-history', item.id] });
      if (purpose === 'show') setShown({ code: value, until: Date.now() + left * 1000 });
      else
        setSaid(
          (await copyText(value))
            ? { tone: 'success', text: t('vault.copied', { label: t('vault.login.code') }) }
            : { tone: 'error', text: t('vault.copyFailed') },
        );
    } catch (cause) {
      setShown(null);
      if (cause instanceof ApiError && cause.status === 403) {
        lock.set({ until: null });
        if (!again) setConfirming(purpose);
      } else setSaid({ tone: 'error', text: errorText(cause) });
    } finally {
      setBusy(false);
    }
  };

  // Each second while shown; a new code when this one ends.
  useEffect(() => {
    if (!shown) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [shown]);
  const ended = shown !== null && now >= shown.until;
  // biome-ignore lint/correctness/useExhaustiveDependencies: renew once, when the shown code ends.
  useEffect(() => {
    if (ended && open && !busy) void run('show', true);
  }, [ended, open]);
  useEffect(() => {
    if (!open) setShown(null);
  }, [open]);
  const saved = item.updatedAt;
  useEffect(() => {
    if (saved) setShown(null);
  }, [saved]);

  const ask = (purpose: 'show' | 'copy') => (open ? void run(purpose) : setConfirming(purpose));
  const left = shown ? Math.max(0, Math.ceil((shown.until - now) / 1000)) : 0;
  const code = shown ? shown.code.replace(/^(\d{3,4})(\d{3,4})$/, '$1 $2') : null;
  const showLabel = shown
    ? t('vault.hideValue', { what: t('vault.login.theCode') })
    : t('vault.showValue', { what: t('vault.login.theCode') });
  return (
    <div className="vault-field">
      <dt className="label">{t('vault.login.code')}</dt>
      <dd>
        <span className={`vault-value vault-mono${code ? ' vault-code' : ' masked'}`} dir="ltr">
          {code ?? t('vault.login.codeMasked')}
        </span>
        {code && <span className="supporting vault-code-left">{t('vault.login.codeLeft', { count: left })}</span>}
        <span className="vault-actions">
          <button
            type="button"
            className="icon-button"
            aria-label={showLabel}
            title={showLabel}
            disabled={busy && !shown}
            onClick={() => (shown ? setShown(null) : ask('show'))}
          >
            {shown ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={t('vault.copyValue', { what: t('vault.login.theCode') })}
            title={t('vault.copyValue', { what: t('vault.login.theCode') })}
            disabled={busy}
            onClick={() => ask('copy')}
          >
            <Copy size={18} aria-hidden="true" />
          </button>
        </span>
      </dd>
      {said && (
        <dd className="vault-said">
          <Notice tone={said.tone}>
            <p>{said.text}</p>
          </Notice>
        </dd>
      )}
      {confirming && (
        <ConfirmItsYou
          onClose={() => setConfirming(null)}
          onConfirmed={() => {
            const purpose = confirming;
            setConfirming(null);
            void run(purpose);
          }}
        />
      )}
    </div>
  );
}

// The text of a QR code in a picture, or null. The reader loads only when a picture is chosen.
async function readQr(file: File): Promise<string | null> {
  const { default: jsQR } = await import('jsqr');
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const pixels = context.getImageData(0, 0, width, height);
  return jsQR(pixels.data, width, height, { inversionAttempts: 'attemptBoth' })?.data ?? null;
}
