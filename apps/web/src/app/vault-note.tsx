import {
  type NoteInput,
  NoteInputSchema,
  type NoteItem,
  noteProblems,
  type VariableInput,
  VariableInputSchema,
  type VariableItem,
  type VaultItem,
  type VaultProblems,
  variableProblems,
} from '@app/contracts';
import { type FormEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText } from '../api';
import { Dialog } from '../components/overlay';
import { Field, Notice } from '../components/ui';
import { Foot, Note, Peek, TextField, useForm, useSave } from './vault-card';
import { ExpiresField } from './vault-copy';
import { Detail, KindTile, MoreOptions, NO_FILL, SecretDetail, VaultPromise } from './vault-parts';

// Command variables (a value for commands on the assistant's computer, by its name) and secure notes (text only the
// person sees). Both values are sealed.

// Whether another item of the vault already gives commands this name: a variable's, or an API key's.
export function variableTaken(items: VaultItem[], name: string, self: string | undefined): boolean {
  return items.some(
    (one) =>
      one.id !== self &&
      ((one.kind === 'variable' && one.name === name) || (one.kind === 'apiKey' && one.commandVar === name)),
  );
}

export function VariableDetails({ item, path }: { item: VariableItem; path: string }) {
  const { t } = useTranslation();
  return (
    <>
      <Detail label={t('vault.variable.name')} mono copy={item.name}>
        {item.name}
      </Detail>
      <SecretDetail
        label={t('vault.variable.value')}
        what={t('vault.variable.theValue')}
        mask={t('vault.masked', { hint: item.hint })}
        item={item}
        path={path}
      />
    </>
  );
}

export function NoteDetails({ item, path }: { item: NoteItem; path: string }) {
  const { t } = useTranslation();
  return (
    <SecretDetail
      label={t('vault.note.text')}
      what={t('vault.note.theText')}
      mask={t('vault.note.masked')}
      item={item}
      path={path}
      text
    />
  );
}

export function VariableForm({
  path,
  spaceId,
  item,
  items,
  onClose,
}: {
  path: string;
  spaceId: string;
  item: VariableItem | null;
  items: VaultItem[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const form = useForm({ name: item?.name ?? '', value: '', note: item?.note ?? '' });
  const [expires, setExpires] = useState(item?.expires ?? '');
  const [peek, setPeek] = useState(false);
  const save = useSave(path, spaceId, item);
  const { draft, set, problems, id } = form;
  const problem = (field: keyof VaultProblems) => (problems[field] ? t(`vault.problems.${problems[field]}`) : null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body: VariableInput = {
      name: draft.name.trim(),
      note: draft.note,
      ...(draft.value ? { value: draft.value } : {}),
    };
    const found = variableProblems(VariableInputSchema.parse(body), item !== null);
    if (!found.name && variableTaken(items, body.name, item?.id)) found.name = 'variableTaken';
    form.setProblems(found);
    form.setFailed(null);
    if (Object.keys(found).length) return document.getElementById(id(Object.keys(found)[0] ?? ''))?.focus();
    form.setBusy(true);
    try {
      await save({ ...body, expires: expires || null }, 'variable');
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
      icon={<KindTile kind="variable" />}
      title={item ? t('vault.form.editTitle', { title: item.title }) : t('vault.variable.addTitle')}
      onClose={onClose}
    >
      <form className="stack vault-form" onSubmit={submit} noValidate autoComplete="off">
        {form.failed && <Notice tone="error">{form.failed}</Notice>}
        <TextField
          id={id('name')}
          label={t('vault.variable.name')}
          hint={t('vault.variable.nameHint')}
          problem={problem('name')}
          value={draft.name}
          onChange={(name) => set({ name })}
          input={{
            className: 'input vault-mono',
            dir: 'ltr',
            autoCapitalize: 'characters',
            spellCheck: false,
            placeholder: t('vault.variable.namePlaceholder'),
          }}
        />
        <TextField
          id={id('value')}
          label={item ? t('vault.variable.valueKeep') : t('vault.variable.value')}
          hint={
            draft.value && draft.value.length < 6
              ? t('vault.variable.valueShort')
              : item
                ? t('vault.variable.valueKeepHint', { hint: item.hint })
                : t('vault.variable.valueHint')
          }
          problem={problem('value')}
          value={draft.value}
          onChange={(value) => set({ value })}
          input={{ className: 'input vault-mono', type: peek ? 'text' : 'password', dir: 'ltr', spellCheck: false }}
          after={<Peek peek={peek} onToggle={() => setPeek(!peek)} />}
        />
        <MoreOptions what={t('vault.variable.more')} startOpen={Boolean(item?.note || item?.expires)}>
          <Note value={draft.note} onChange={(note) => set({ note })} />
          <ExpiresField value={expires} onChange={setExpires} />
        </MoreOptions>
        <VaultPromise>{t('vault.variable.namesOnly')}</VaultPromise>
        <Foot busy={form.busy} onClose={onClose} />
      </form>
    </Dialog>
  );
}

export function NoteForm({
  path,
  spaceId,
  item,
  onClose,
}: {
  path: string;
  spaceId: string;
  item: NoteItem | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const form = useForm({ title: item?.title ?? '', text: '' });
  const [expires, setExpires] = useState(item?.expires ?? '');
  const textRef = useRef<HTMLTextAreaElement>(null);
  const save = useSave(path, spaceId, item);
  const { draft, set, problems, id } = form;
  const problem = (field: keyof VaultProblems) => (problems[field] ? t(`vault.problems.${problems[field]}`) : null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body: NoteInput = { title: draft.title, ...(draft.text.trim() ? { text: draft.text } : {}) };
    const found = noteProblems(NoteInputSchema.parse(body), item !== null);
    form.setProblems(found);
    form.setFailed(null);
    if (found.title) return document.getElementById(id('title'))?.focus();
    if (found.text) return textRef.current?.focus();
    form.setBusy(true);
    try {
      await save({ ...body, expires: expires || null }, 'note');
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
      icon={<KindTile kind="note" />}
      title={item ? t('vault.form.editTitle', { title: item.title }) : t('vault.note.addTitle')}
      onClose={onClose}
    >
      <form className="stack vault-form" onSubmit={submit} noValidate autoComplete="off">
        {form.failed && <Notice tone="error">{form.failed}</Notice>}
        <TextField
          id={id('title')}
          label={t('vault.form.title')}
          hint={t('vault.note.titleHint')}
          problem={problem('title')}
          value={draft.title}
          onChange={(title) => set({ title })}
        />
        <Field
          label={item ? t('vault.note.textKeep') : t('vault.note.text')}
          hint={item ? t('vault.note.textKeepHint') : t('vault.note.textHint')}
          error={problem('text')}
        >
          {(props) => (
            <textarea
              {...props}
              ref={textRef}
              {...NO_FILL}
              className="textarea"
              rows={6}
              dir="auto"
              maxLength={20_000}
              value={draft.text}
              onChange={(event) => set({ text: event.target.value })}
            />
          )}
        </Field>
        <MoreOptions what={t('vault.note.more')} startOpen={Boolean(item?.expires)}>
          <ExpiresField value={expires} onChange={setExpires} />
        </MoreOptions>
        <VaultPromise>{t('vault.note.forYou')}</VaultPromise>
        <Foot busy={form.busy} onClose={onClose} />
      </form>
    </Dialog>
  );
}
