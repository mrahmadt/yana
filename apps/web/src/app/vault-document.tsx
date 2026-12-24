import {
  DOCUMENT_SEALED,
  DOCUMENT_TYPES,
  type DocumentInput,
  DocumentInputSchema,
  type DocumentItem,
  type DocumentSealed,
  type DocumentType,
  documentProblems,
  type VaultProblems,
} from '@app/contracts';
import { Pencil } from 'lucide-react';
import { type FormEvent, type InputHTMLAttributes, type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText } from '../api';
import { MoreOptions } from '../components/more-options';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { countryName, Foot, Note, Peek, TextField, useCountries, useForm, useSave } from './vault-card';
import { dayWords, useExpiryMark } from './vault-copy';
import { Detail, KindTile, SecretDetail, showProblems, useName, VaultPromise } from './vault-parts';

// Identity documents: a passport, an ID card and the like. What an assistant sees is its kind, country, end date and
// which details are saved; the details themselves are sealed.

// In place of a sealed value.
const MASK = '••••••••';

const isDate = (field: DocumentSealed) => field === 'birth' || field === 'issued';

export function DocumentDetails({ item, path }: { item: DocumentItem; path: string }) {
  const { t } = useTranslation();
  const ends = useExpiryMark(item, false);
  return (
    <>
      {DOCUMENT_SEALED.filter((field) => item.saved.includes(field)).map((field) => (
        <SecretDetail
          key={field}
          label={t(`vault.document.${field}`)}
          what={t(`vault.document.the.${field}`)}
          mask={MASK}
          item={item}
          path={path}
          field={field === 'number' ? undefined : field}
          text={field !== 'number'}
          words={isDate(field) ? dayWords : undefined}
        />
      ))}
      {!ends && (
        <Detail label={t('vault.document.expires')}>
          {item.expires ? dayWords(item.expires) : t('vault.document.noEnd')}
        </Detail>
      )}
    </>
  );
}

// Under the title: what it is, and whose.
export function DocumentKind({ item }: { item: DocumentItem }) {
  const { t, i18n } = useTranslation();
  const kind = t(`vault.document.types.${item.type}`);
  return item.country ? `${kind} · ${countryName(item.country, i18n.language)}` : kind;
}

// At the top of the page when the document ends soon, or has ended.
export function DocumentEnd({ item }: { item: DocumentItem }) {
  const { t } = useTranslation();
  const ends = useExpiryMark(item, false);
  if (!ends || !item.expires) return null;
  const date = dayWords(item.expires);
  return (
    <Notice tone={ends.tone === 'danger' ? 'error' : 'warning'}>
      <p>
        <strong className="label">
          {t(ends.tone === 'danger' ? 'vault.document.ended' : 'vault.document.endsOn', { date })}
        </strong>
        {item.type === 'passport' && ends.tone !== 'danger' && <> {t('vault.document.sixMonths')}</>}
      </p>
    </Notice>
  );
}

// A sealed detail in the edit form: a line with a pencil, which opens its field. It stays as it is until then.
function EditLine({
  label,
  what,
  saved,
  removed,
  open,
  onOpen,
  onKeep,
  onRemove,
  children,
}: {
  label: string;
  what: string;
  saved: boolean;
  removed: boolean;
  open: boolean;
  onOpen: () => void;
  onKeep: () => void;
  onRemove?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const line = useRef<HTMLLIElement>(null);
  const state = open ? 'open' : removed ? 'removed' : 'kept';
  const was = useRef(state);
  // The pressed button is gone: the field, or the line's button, takes its place.
  useEffect(() => {
    if (was.current === state) return;
    was.current = state;
    line.current?.querySelector<HTMLElement>(state === 'open' ? 'input' : 'button')?.focus();
  }, [state]);
  if (open)
    return (
      <li ref={line} className="document-line open">
        {children}
        <div className="row">
          <Button onClick={onKeep}>{t(saved ? 'vault.document.keep' : 'common.cancel')}</Button>
          {onRemove && (
            <Button variant="danger-outline" onClick={onRemove}>
              {t('vault.remove')}
            </Button>
          )}
        </div>
      </li>
    );
  return (
    <li ref={line} className={`document-line ${removed ? 'removed' : ''}`}>
      <span className="supporting">{label}</span>
      <span className={removed || !saved ? 'supporting' : 'vault-mono supporting'}>
        {removed ? (
          t('vault.document.removed')
        ) : saved ? (
          <>
            <span aria-hidden="true">{MASK}</span>
            <span className="visually-hidden">{t('vault.document.kept')}</span>
          </>
        ) : (
          t('vault.document.noEnd')
        )}
      </span>
      {removed ? (
        <Button onClick={onKeep}>{t('vault.document.keep')}</Button>
      ) : (
        <button
          type="button"
          className="icon-button"
          aria-label={t(saved ? 'vault.document.change' : 'vault.document.add', { what })}
          title={t(saved ? 'vault.document.change' : 'vault.document.add', { what })}
          onClick={onOpen}
        >
          <Pencil size={18} aria-hidden="true" />
        </button>
      )}
    </li>
  );
}

export function DocumentForm({
  path,
  spaceId,
  item,
  onClose,
}: {
  path: string;
  spaceId: string;
  item: DocumentItem | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const countries = useCountries();
  const form = useForm({
    type: (item?.type ?? 'passport') as string,
    country: item?.country ?? '',
    expires: item?.expires ?? '',
    note: item?.note ?? '',
    number: '',
    given: '',
    family: '',
    birth: '',
    issued: '',
    authority: '',
  });
  const [peek, setPeek] = useState(false);
  // What the person chose for the saved details; the others stay as they are.
  const [chosen, setChosen] = useState<Partial<Record<DocumentSealed, 'replace' | 'remove'>>>({});
  const save = useSave(path, spaceId, item);
  const { draft, set, problems, id } = form;
  const type = draft.type as DocumentType;
  const name = useName(item, t(`vault.document.types.${type}`));
  const problem = (field: keyof VaultProblems) => (problems[field] ? t(`vault.problems.${problems[field]}`) : null);
  const choose = (field: DocumentSealed, how?: 'replace' | 'remove') => setChosen((old) => ({ ...old, [field]: how }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const { expires, ...rest } = draft;
    const body: DocumentInput = {
      ...rest,
      type,
      title: name.saved,
      clear: DOCUMENT_SEALED.flatMap((field) => (field !== 'number' && chosen[field] === 'remove' ? [field] : [])),
    };
    const parsed = DocumentInputSchema.safeParse(body);
    const found = parsed.success ? documentProblems(parsed.data, item !== null) : {};
    form.setFailed(null);
    if (Object.keys(found).length) return showProblems(event.currentTarget, () => form.setProblems(found));
    form.setProblems(found);
    form.setBusy(true);
    try {
      await save({ ...body, expires: expires || null }, 'document');
      onClose();
    } catch (cause) {
      form.setFailed(errorText(cause));
    } finally {
      form.setBusy(false);
    }
  };

  const sealed = (field: DocumentSealed, input?: InputHTMLAttributes<HTMLInputElement>, hint?: string) => (
    <TextField
      key={field}
      id={id(field)}
      label={
        field === 'number' || item ? (
          t(`vault.document.${field}`)
        ) : (
          <>
            {t(`vault.document.${field}`)} <span className="supporting">{t('vault.form.optional')}</span>
          </>
        )
      }
      hint={hint}
      problem={field === 'number' || field === 'birth' || field === 'issued' ? problem(field) : null}
      value={draft[field]}
      onChange={(value) => set({ [field]: value })}
      input={isDate(field) ? { type: 'date', dir: 'ltr' } : input}
      after={field === 'number' ? <Peek peek={peek} onToggle={() => setPeek(!peek)} /> : undefined}
    />
  );
  const number = {
    className: 'input vault-mono',
    type: peek ? 'text' : 'password',
    dir: 'ltr',
    maxLength: 50,
  } as const;
  const words = { maxLength: 200 };
  const title = (
    <TextField
      id={id('title')}
      label={t('vault.form.title')}
      hint={t('vault.document.titleHint')}
      problem={problem('title')}
      value={name.shown}
      onChange={name.set}
      input={{ maxLength: 100 }}
    />
  );
  const kindAndCountry = (
    <div className="vault-two">
      <Field label={t('vault.document.type')}>
        {(props) => (
          <select {...props} className="select" value={type} onChange={(event) => set({ type: event.target.value })}>
            {DOCUMENT_TYPES.map((one) => (
              <option key={one} value={one}>
                {t(`vault.document.types.${one}`)}
              </option>
            ))}
          </select>
        )}
      </Field>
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
  );
  const expires = (
    <TextField
      id={id('expires')}
      label={
        <>
          {t('vault.document.expires')} <span className="supporting">{t('vault.form.optional')}</span>
        </>
      }
      hint={t(type === 'passport' ? 'vault.document.remindPassport' : 'vault.document.remind')}
      value={draft.expires}
      onChange={(value) => set({ expires: value })}
      input={{ type: 'date', dir: 'ltr' }}
    />
  );
  const note = <Note value={draft.note} onChange={(value) => set({ note: value })} />;

  return (
    <Dialog
      open
      busy={form.busy}
      icon={<KindTile kind="document" />}
      title={item ? t('vault.form.editTitle', { title: item.title }) : t('vault.document.addTitle')}
      onClose={onClose}
    >
      <form className="stack vault-form" onSubmit={submit} noValidate autoComplete="off">
        {form.failed && <Notice tone="error">{form.failed}</Notice>}
        {item ? (
          <>
            {title}
            {kindAndCountry}
            {expires}
            <div className="stack-8">
              <h3 className="label">{t('vault.document.details')}</h3>
              <ul className="document-lines">
                {DOCUMENT_SEALED.map((field) => {
                  const saved = item.saved.includes(field);
                  return (
                    <EditLine
                      key={field}
                      label={t(`vault.document.${field}`)}
                      what={t(`vault.document.the.${field}`)}
                      saved={saved}
                      removed={chosen[field] === 'remove'}
                      open={chosen[field] === 'replace'}
                      onOpen={() => choose(field, 'replace')}
                      onKeep={() => {
                        set({ [field]: '' });
                        form.setProblems({ ...problems, [field]: undefined });
                        choose(field);
                      }}
                      onRemove={
                        saved && field !== 'number'
                          ? () => {
                              set({ [field]: '' });
                              choose(field, 'remove');
                            }
                          : undefined
                      }
                    >
                      {sealed(
                        field,
                        field === 'number' ? number : words,
                        field === 'given' ? t('vault.document.nameHint') : undefined,
                      )}
                    </EditLine>
                  );
                })}
              </ul>
              <p className="supporting">{t('vault.document.linesHint')}</p>
            </div>
            <MoreOptions what={t('vault.form.note')} startOpen={Boolean(item.note)}>
              {note}
            </MoreOptions>
          </>
        ) : (
          <>
            {kindAndCountry}
            {sealed('number', number)}
            <div className="vault-two">
              {sealed('given', words)}
              {sealed('family', words)}
            </div>
            <p className="supporting">{t('vault.document.nameHint')}</p>
            <div className="vault-two">
              {sealed('birth')}
              {expires}
            </div>
            {title}
            <MoreOptions what={t('vault.document.more')} startOpen={false} problems={problems} fields={['issued']}>
              <div className="vault-two">
                {sealed('issued')}
                {sealed('authority', words)}
              </div>
              {note}
            </MoreOptions>
          </>
        )}
        <VaultPromise>{t('vault.document.promise')}</VaultPromise>
        <Foot busy={form.busy} onClose={onClose} />
      </form>
    </Dialog>
  );
}
