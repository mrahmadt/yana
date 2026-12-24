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
import { type FormEvent, type InputHTMLAttributes, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText } from '../api';
import { MoreOptions } from '../components/more-options';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { countryName, Foot, Note, Peek, TextField, useCountries, useForm, useSave } from './vault-card';
import { dayWords } from './vault-copy';
import { Detail, KindTile, SecretDetail, showProblems, useName, VaultPromise } from './vault-parts';

// Identity documents: a passport, an ID card and the like. What an assistant sees is its kind, country, end date and
// which details are saved; the details themselves are sealed.

const isDate = (field: DocumentSealed) => field === 'birth' || field === 'issued';

export function DocumentDetails({ item, path }: { item: DocumentItem; path: string }) {
  const { t, i18n } = useTranslation();
  return (
    <>
      {DOCUMENT_SEALED.filter((field) => item.saved.includes(field)).map((field) => (
        <SecretDetail
          key={field}
          label={t(`vault.document.${field}`)}
          what={t(`vault.document.the.${field}`)}
          mask="••••••••"
          item={item}
          path={path}
          field={field === 'number' ? undefined : field}
          text={field !== 'number'}
          words={isDate(field) ? dayWords : undefined}
        />
      ))}
      <Detail label={t('vault.document.type')}>{t(`vault.document.types.${item.type}`)}</Detail>
      {item.country && <Detail label={t('vault.contact.country')}>{countryName(item.country, i18n.language)}</Detail>}
      <Detail label={t('vault.document.expires')}>
        {item.expires ? dayWords(item.expires) : t('vault.document.noEnd')}
      </Detail>
    </>
  );
}

// A saved detail in the edit form: kept as it is, unless the person replaces or removes it.
function Saved({
  label,
  removed,
  onReplace,
  onRemove,
  onKeep,
}: {
  label: string;
  removed: boolean;
  onReplace: () => void;
  onRemove?: () => void;
  onKeep: () => void;
}) {
  const { t } = useTranslation();
  return (
    <fieldset className="plain-fieldset field" aria-label={label}>
      <span className="label">{label}</span>
      <div className="vault-saved">
        <span className="supporting">{t(removed ? 'vault.document.removed' : 'vault.document.kept')}</span>
        {removed ? (
          <Button onClick={onKeep}>{t('vault.document.keep')}</Button>
        ) : (
          <span className="row">
            <Button onClick={onReplace}>{t('vault.document.replace')}</Button>
            {onRemove && <Button onClick={onRemove}>{t('vault.remove')}</Button>}
          </span>
        )}
      </div>
    </fieldset>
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

  const sealed = (field: DocumentSealed, input?: InputHTMLAttributes<HTMLInputElement>) => {
    const label = t(`vault.document.${field}`);
    if (item?.saved.includes(field) && chosen[field] !== 'replace')
      return (
        <Saved
          key={field}
          label={label}
          removed={chosen[field] === 'remove'}
          onReplace={() => choose(field, 'replace')}
          onRemove={field === 'number' ? undefined : () => choose(field, 'remove')}
          onKeep={() => choose(field)}
        />
      );
    return (
      <TextField
        key={field}
        id={id(field)}
        label={
          field === 'number' ? (
            label
          ) : (
            <>
              {label} <span className="supporting">{t('vault.form.optional')}</span>
            </>
          )
        }
        problem={field === 'number' || field === 'birth' || field === 'issued' ? problem(field) : null}
        value={draft[field]}
        onChange={(value) => set({ [field]: value })}
        input={isDate(field) ? { type: 'date', dir: 'ltr' } : input}
        after={field === 'number' ? <Peek peek={peek} onToggle={() => setPeek(!peek)} /> : undefined}
      />
    );
  };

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
        <div className="vault-two">
          <Field label={t('vault.document.type')}>
            {(props) => (
              <select
                {...props}
                className="select"
                value={type}
                onChange={(event) => set({ type: event.target.value })}
              >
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
        {sealed('number', {
          className: 'input vault-mono',
          type: peek ? 'text' : 'password',
          dir: 'ltr',
          maxLength: 50,
        })}
        <div className="vault-two">
          {sealed('given', { maxLength: 200 })}
          {sealed('family', { maxLength: 200 })}
        </div>
        <p className="supporting">{t('vault.document.nameHint')}</p>
        <div className="vault-two">
          {sealed('birth')}
          <TextField
            id={id('expires')}
            label={
              <>
                {t('vault.document.expires')} <span className="supporting">{t('vault.form.optional')}</span>
              </>
            }
            hint={t(type === 'passport' ? 'vault.document.remindPassport' : 'vault.document.remind')}
            value={draft.expires}
            onChange={(expires) => set({ expires })}
            input={{ type: 'date', dir: 'ltr' }}
          />
        </div>
        <TextField
          id={id('title')}
          label={t('vault.form.title')}
          hint={t('vault.document.titleHint')}
          problem={problem('title')}
          value={name.shown}
          onChange={name.set}
          input={{ maxLength: 100 }}
        />
        <MoreOptions
          what={t('vault.document.more')}
          startOpen={Boolean(item?.note || item?.saved.includes('issued') || item?.saved.includes('authority'))}
        >
          <div className="vault-two">
            {sealed('issued')}
            {sealed('authority', { maxLength: 200 })}
          </div>
          <Note value={draft.note} onChange={(note) => set({ note })} />
        </MoreOptions>
        <VaultPromise>{t('vault.document.promise')}</VaultPromise>
        <Foot busy={form.busy} onClose={onClose} />
      </form>
    </Dialog>
  );
}
