import {
  type CardInput,
  CardInputSchema,
  type CardItem,
  type ContactInput,
  ContactInputSchema,
  type ContactItem,
  cardBrand,
  cardProblems,
  contactProblems,
  type VaultItem,
  type VaultProblems,
} from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff } from 'lucide-react';
import { type FormEvent, type InputHTMLAttributes, type ReactNode, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { api, errorText } from '../api';
import { MoreOptions } from '../components/more-options';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { ExpiresField } from './vault-copy';
import { CardTile, Detail, KindTile, NO_FILL, SecretDetail, showProblems, useName, VaultPromise } from './vault-parts';

// Cards and contacts. A card's number and security code are sealed; a contact is not secret, as a shop's form asks for
// it in the open.

// The countries and regions the browser can name, by their two-letter codes, in the interface's language.
export function useCountries() {
  const { i18n } = useTranslation();
  return useMemo(() => {
    const names = new Intl.DisplayNames([i18n.language], { type: 'region' });
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const groups = new Set(['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ']);
    const list: { code: string; name: string }[] = [];
    for (const a of letters)
      for (const b of letters) {
        const code = a + b;
        const name = names.of(code);
        if (name && name !== code && !groups.has(code)) list.push({ code, name });
      }
    return list.sort((x, y) => x.name.localeCompare(y.name, i18n.language));
  }, [i18n.language]);
}

export function countryName(code: string, language: string): string {
  if (!code) return '';
  return new Intl.DisplayNames([language], { type: 'region' }).of(code) ?? code;
}

export function CardDetails({
  item,
  path,
  base,
  items,
}: {
  item: CardItem;
  path: string;
  base: string;
  items: VaultItem[];
}) {
  const { t } = useTranslation();
  const contact = items.find((one) => one.id === item.contactId && one.kind === 'contact');
  return (
    <>
      <SecretDetail
        label={t('vault.card.number')}
        what={t('vault.card.theNumber')}
        mask={t('vault.card.masked', { hint: item.hint })}
        item={item}
        path={path}
      />
      <Detail label={t('vault.card.brand')}>{t(`vault.card.brands.${item.brand}`)}</Detail>
      <Detail label={t('vault.card.expiry')} mono>
        {item.expiry}
      </Detail>
      {item.name && (
        <Detail label={t('vault.card.name')} copy={item.name}>
          {item.name}
        </Detail>
      )}
      {item.cvc ? (
        <SecretDetail
          label={t('vault.card.cvc')}
          what={t('vault.card.theCvc')}
          mask="•••"
          item={item}
          path={path}
          field="cvc"
        />
      ) : (
        <Detail label={t('vault.card.cvc')}>{t('vault.card.cvcNotSaved')}</Detail>
      )}
      <Detail label={t('vault.card.contact')}>
        {contact ? (
          <Link to={`${base}/${contact.id}`}>
            <bdi>{contact.title}</bdi>
          </Link>
        ) : (
          t('vault.card.noContact')
        )}
      </Detail>
    </>
  );
}

export function ContactDetails({ item }: { item: ContactItem }) {
  const { t, i18n } = useTranslation();
  const address = [
    item.street,
    item.street2,
    [item.city, item.postal].filter(Boolean).join(' '),
    item.region,
    countryName(item.country, i18n.language),
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <>
      <Detail label={t('vault.contact.name')} copy={item.name}>
        {item.name}
      </Detail>
      {item.email && (
        <Detail label={t('vault.contact.email')} copy={item.email}>
          {item.email}
        </Detail>
      )}
      {item.phone && (
        <Detail label={t('vault.contact.phone')} copy={item.phone}>
          <bdi dir="ltr">{item.phone}</bdi>
        </Detail>
      )}
      {address && (
        <Detail label={t('vault.contact.address')} copy={address}>
          {address}
        </Detail>
      )}
    </>
  );
}

// What both forms share: saving, the problems by field, and the fields' look.
export function useForm<T extends Record<string, string>>(start: T) {
  const ids = useId();
  const [draft, setDraft] = useState<T>(start);
  const [problems, setProblems] = useState<VaultProblems>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = (field: string) => `${ids}-${field}`;
  const set = (change: Partial<T>) => setDraft((old) => ({ ...old, ...change }));
  return { draft, set, problems, setProblems, failed, setFailed, busy, setBusy, id };
}

// `open`: a new item opens on its page, where it has a next step.
export function useSave(path: string, spaceId: string, item: VaultItem | null, open = false) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  return async (body: Record<string, unknown>, kind: VaultItem['kind']) => {
    const done = item
      ? await api<VaultItem>('PATCH', `${path}/${item.id}`, body)
      : await api<VaultItem>('POST', path, { kind, ...body });
    await queryClient.invalidateQueries({ queryKey: ['vault', spaceId] });
    void queryClient.invalidateQueries({ queryKey: ['vault-history', done.id] });
    const flash = { notice: 'saved', title: done.title };
    if (open && !item) navigate(`/settings/space/${spaceId}/vault/${done.id}`, { state: { flash } });
    else navigate(location.pathname, { replace: true, state: { flash } });
  };
}

export function TextField({
  id,
  label,
  hint,
  problem,
  value,
  onChange,
  input,
  after,
}: {
  id: string;
  label: ReactNode;
  hint?: string;
  problem?: string | null;
  value: string;
  onChange: (value: string) => void;
  input?: InputHTMLAttributes<HTMLInputElement>;
  after?: ReactNode;
}) {
  const described = [hint ? `${id}-hint` : '', problem ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;
  const field = (
    <input
      id={id}
      className="input"
      dir="auto"
      {...NO_FILL}
      {...input}
      value={value}
      aria-invalid={problem ? true : undefined}
      aria-describedby={described}
      onChange={(event) => onChange(event.target.value)}
    />
  );
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      {after ? (
        <div className="vault-secret-input">
          {field}
          {after}
        </div>
      ) : (
        field
      )}
      {hint && (
        <p id={`${id}-hint`} className="supporting">
          {hint}
        </p>
      )}
      {problem && (
        <p id={`${id}-error`} className="field-error">
          {problem}
        </p>
      )}
    </div>
  );
}

// `anyway`: a warning is shown, and saving goes on in spite of it.
export function Foot({ busy, anyway, onClose }: { busy: boolean; anyway?: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="row spread vault-foot">
      <button type="button" className="button quiet" onClick={onClose} disabled={busy}>
        {t('common.cancel')}
      </button>
      <Button type="submit" variant="primary" busy={busy}>
        {t(anyway ? 'vault.unencrypted.save' : 'common.save')}
      </Button>
    </div>
  );
}

export function Note({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useTranslation();
  return (
    <Field label={t('vault.form.note')} hint={t('vault.form.noteHint')}>
      {(props) => (
        <textarea
          {...props}
          {...NO_FILL}
          className="textarea"
          rows={2}
          dir="auto"
          maxLength={1000}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

export function Peek({ peek, onToggle }: { peek: boolean; onToggle: () => void }) {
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

export function CardForm({
  path,
  spaceId,
  item,
  items,
  onClose,
}: {
  path: string;
  spaceId: string;
  item: CardItem | null;
  items: VaultItem[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const form = useForm({
    title: item?.title ?? '',
    note: item?.note ?? '',
    number: '',
    expiry: item?.expiry ?? '',
    name: item?.name ?? '',
    cvc: '',
    contactId: item?.contactId ?? '',
  });
  const [clearCvc, setClearCvc] = useState(false);
  const [peek, setPeek] = useState(false);
  const save = useSave(path, spaceId, item);
  const contacts = items.filter((one): one is ContactItem => one.kind === 'contact');
  const { draft, set, problems, id } = form;
  const digits = draft.number.replace(/[\s-]/g, '');
  const problem = (field: keyof VaultProblems) => (problems[field] ? t(`vault.problems.${problems[field]}`) : null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body: CardInput = {
      title: draft.title,
      note: draft.note,
      ...(draft.number.trim() ? { number: draft.number } : {}),
      expiry: draft.expiry,
      name: draft.name,
      ...(draft.cvc.trim() ? { cvc: draft.cvc } : {}),
      contactId: contacts.some((one) => one.id === draft.contactId) ? draft.contactId : null,
      clear: clearCvc ? ['cvc'] : [],
    };
    const found = cardProblems(CardInputSchema.parse(body), item !== null);
    form.setFailed(null);
    if (Object.keys(found).length) return showProblems(event.currentTarget, () => form.setProblems(found));
    form.setProblems(found);
    form.setBusy(true);
    try {
      await save(body, 'card');
      onClose();
    } catch (cause) {
      form.setFailed(errorText(cause));
    } finally {
      form.setBusy(false);
    }
  };

  return (
    <Dialog
      open
      busy={form.busy}
      icon={<CardTile brand={digits ? cardBrand(digits) : (item?.brand ?? 'other')} />}
      title={item ? t('vault.form.editTitle', { title: item.title }) : t('vault.card.addTitle')}
      onClose={onClose}
    >
      <form className="stack vault-form" onSubmit={submit} noValidate autoComplete="off">
        {form.failed && <Notice tone="error">{form.failed}</Notice>}
        <TextField
          id={id('number')}
          label={item ? t('vault.card.numberKeep') : t('vault.card.number')}
          hint={item ? t('vault.card.numberKeepHint', { hint: item.hint }) : undefined}
          problem={problem('number')}
          value={draft.number}
          onChange={(number) => set({ number })}
          input={{
            className: 'input vault-mono',
            type: peek ? 'text' : 'password',
            inputMode: 'numeric',
            dir: 'ltr',
            placeholder: t('vault.card.numberPlaceholder'),
          }}
          after={<Peek peek={peek} onToggle={() => setPeek(!peek)} />}
        />
        <div className="vault-two">
          <TextField
            id={id('expiry')}
            label={t('vault.card.expiry')}
            problem={problem('expiry')}
            value={draft.expiry}
            onChange={(expiry) => set({ expiry })}
            input={{
              className: 'input vault-mono',
              inputMode: 'numeric',
              dir: 'ltr',
              placeholder: t('vault.card.expiryPlaceholder'),
            }}
          />
          <TextField
            id={id('cvc')}
            label={
              <>
                {t('vault.card.cvc')} <span className="supporting">{t('vault.form.optional')}</span>
              </>
            }
            problem={problem('cvc')}
            value={draft.cvc}
            onChange={(cvc) => set({ cvc })}
            input={{
              className: 'input vault-mono',
              type: 'password',
              inputMode: 'numeric',
              dir: item?.cvc && !draft.cvc ? 'auto' : 'ltr',
              disabled: clearCvc,
              placeholder: item?.cvc ? t('vault.login.keepValue') : undefined,
            }}
          />
        </div>
        <p className="supporting">{t('vault.card.cvcHint')}</p>
        {item?.cvc && (
          <label className="check">
            <input type="checkbox" checked={clearCvc} onChange={(event) => setClearCvc(event.target.checked)} />
            {t('vault.card.removeCvc')}
          </label>
        )}
        <TextField id={id('name')} label={t('vault.card.name')} value={draft.name} onChange={(name) => set({ name })} />
        <TextField
          id={id('title')}
          label={t('vault.form.title')}
          hint={t('vault.card.titleHint')}
          problem={problem('title')}
          value={draft.title}
          onChange={(title) => set({ title })}
        />
        <MoreOptions what={t('vault.card.more')} startOpen={Boolean(item?.contactId || item?.note)}>
          <Field label={t('vault.card.contact')} hint={contacts.length ? undefined : t('vault.card.contactNone')}>
            {(props) => (
              <select
                {...props}
                className="select"
                value={draft.contactId}
                onChange={(event) => set({ contactId: event.target.value })}
              >
                <option value="">{t('vault.card.noContact')}</option>
                {contacts.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.title} · {one.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Note value={draft.note} onChange={(note) => set({ note })} />
        </MoreOptions>
        <VaultPromise>{t('vault.card.promise')}</VaultPromise>
        <Foot busy={form.busy} onClose={onClose} />
      </form>
    </Dialog>
  );
}

export function ContactForm({
  path,
  spaceId,
  item,
  onClose,
}: {
  path: string;
  spaceId: string;
  item: ContactItem | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const countries = useCountries();
  const [expires, setExpires] = useState(item?.expires ?? '');
  const form = useForm({
    note: item?.note ?? '',
    name: item?.name ?? '',
    email: item?.email ?? '',
    phone: item?.phone ?? '',
    street: item?.street ?? '',
    street2: item?.street2 ?? '',
    city: item?.city ?? '',
    region: item?.region ?? '',
    postal: item?.postal ?? '',
    country: item?.country ?? '',
  });
  const save = useSave(path, spaceId, item);
  const { draft, set, problems, id } = form;
  const name = useName(item, draft.name.trim());
  const problem = (field: keyof VaultProblems) => (problems[field] ? t(`vault.problems.${problems[field]}`) : null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body: ContactInput = { ...draft, title: name.saved };
    const found = contactProblems(ContactInputSchema.parse(body));
    // The name comes from the full name: one problem, not two.
    if (found.name) delete found.title;
    form.setFailed(null);
    if (Object.keys(found).length) return showProblems(event.currentTarget, () => form.setProblems(found));
    form.setProblems(found);
    form.setBusy(true);
    try {
      await save({ ...body, expires: expires || null }, 'contact');
      onClose();
    } catch (cause) {
      form.setFailed(errorText(cause));
    } finally {
      form.setBusy(false);
    }
  };

  const text = (
    field: Exclude<keyof typeof draft, 'note' | 'country'>,
    label: ReactNode,
    input?: InputHTMLAttributes<HTMLInputElement>,
  ) => (
    <TextField
      id={id(field)}
      label={label}
      problem={field === 'name' || field === 'email' || field === 'phone' ? problem(field) : null}
      value={draft[field]}
      onChange={(value) => set({ [field]: value })}
      input={input}
    />
  );
  const optional = (label: string) => (
    <>
      {label} <span className="supporting">{t('vault.form.optional')}</span>
    </>
  );

  return (
    <Dialog
      open
      busy={form.busy}
      icon={<KindTile kind="contact" />}
      title={item ? t('vault.form.editTitle', { title: item.title }) : t('vault.contact.addTitle')}
      onClose={onClose}
    >
      <form className="stack vault-form" onSubmit={submit} noValidate autoComplete="off">
        {form.failed && <Notice tone="error">{form.failed}</Notice>}
        {text('name', t('vault.contact.name'))}
        <div className="vault-two">
          {text('email', optional(t('vault.contact.email')), { type: 'email', dir: 'ltr', inputMode: 'email' })}
          {text('phone', optional(t('vault.contact.phone')), { type: 'tel', dir: 'ltr', inputMode: 'tel' })}
        </div>
        {text('street', t('vault.contact.street'))}
        <div className="vault-two">
          {text('city', t('vault.contact.city'))}
          {text('region', optional(t('vault.contact.region')))}
        </div>
        <div className="vault-two">
          {text('postal', t('vault.contact.postal'), { dir: 'ltr' })}
          <Field label={t('vault.contact.country')}>
            {(props) => (
              <select
                {...props}
                className="select"
                value={draft.country}
                onChange={(event) => set({ country: event.target.value })}
              >
                <option value="">{t('vault.contact.noCountry')}</option>
                {countries.map((one) => (
                  <option key={one.code} value={one.code}>
                    {one.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <TextField
          id={id('title')}
          label={t('vault.form.title')}
          hint={t('vault.contact.titleHint')}
          problem={problem('title')}
          value={name.shown}
          onChange={name.set}
          input={{ placeholder: name.saved || t('vault.contact.titleFrom') }}
        />
        <MoreOptions
          what={t('vault.contact.more')}
          startOpen={Boolean(item && (item.street2 || item.note || item.expires))}
        >
          {text('street2', t('vault.contact.street2'))}
          <Note value={draft.note} onChange={(note) => set({ note })} />
          <ExpiresField value={expires} onChange={setExpires} />
        </MoreOptions>
        <VaultPromise open>{t('vault.contact.promise')}</VaultPromise>
        <Foot busy={form.busy} onClose={onClose} />
      </form>
    </Dialog>
  );
}
