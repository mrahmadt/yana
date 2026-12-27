import {
  ApiKeyInputSchema,
  apiKeyProblems,
  LoginInputSchema,
  loginProblems,
  NoteInputSchema,
  noteProblems,
  type VaultProblems,
} from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Foot, Peek, TextField } from '../app/vault-card';
import { HttpWarning, useHttpWarning } from '../app/vault-parts';
import { Dialog } from '../components/overlay';
import { Button, Notice } from '../components/ui';

// Shown above the message box when the message looks like it holds a key or a password, before it is sent.
// `onSave`: missing where what is saved in the vault cannot be used yet, as in a group's chat.
export function SecretCaught({ name, onSave, onSend }: { name: string; onSave?: () => void; onSend: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="composer-problem">
      <Notice tone="warning">
        <p>
          <strong>{t('chat.secret.title')}</strong>
        </p>
        <p>{onSave ? t('chat.secret.body', { name }) : t('groups.secret')}</p>
        <div className="row">
          {onSave && (
            <Button variant="primary" onClick={onSave}>
              {t('chat.secret.save')}
            </Button>
          )}
          <Button onClick={onSend}>{t('chat.secret.send')}</Button>
        </div>
      </Notice>
    </div>
  );
}

// Saves what was caught in the vault: as an API key or a login's password, which assistants can use without seeing it,
// or as a secure note, which only the person sees.
export function SaveSecretDialog({
  spaceId,
  value,
  onSaved,
  onClose,
}: {
  spaceId: string;
  value: string;
  onSaved: (title: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const ids = useId();
  const [kind, setKind] = useState<'apiKey' | 'login' | 'note'>('apiKey');
  const [title, setTitle] = useState('');
  const [address, setAddress] = useState('');
  const [username, setUsername] = useState('');
  const [secret, setSecret] = useState(value);
  const [peek, setPeek] = useState(false);
  const [problems, setProblems] = useState<VaultProblems>({});
  const http = useHttpWarning({ address });
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const problem = (field: string) => {
    const found = problems[field as keyof VaultProblems];
    return found ? t(`vault.problems.${found}`) : null;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFailed(null);
    const body =
      kind === 'apiKey'
        ? { title: title.trim(), address: address.trim(), key: secret.trim(), sentAs: 'bearer' as const, note: '' }
        : kind === 'login'
          ? {
              title: title.trim(),
              address: address.trim(),
              username: username.trim(),
              password: secret.trim(),
              unencrypted: http.accepted,
            }
          : { title: title.trim(), text: secret };
    const found =
      kind === 'apiKey'
        ? apiKeyProblems(ApiKeyInputSchema.parse(body), false)
        : kind === 'login'
          ? loginProblems(LoginInputSchema.parse(body), null)
          : noteProblems(NoteInputSchema.parse(body), false);
    if (found.address === 'addressUnencrypted') {
      setProblems({});
      return http.warn();
    }
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await api('POST', `/api/spaces/${spaceId}/vault`, { kind, ...body });
      void queryClient.invalidateQueries({ queryKey: ['vault', spaceId] });
      onSaved(title.trim());
    } catch (cause) {
      setFailed(errorText(cause));
      setBusy(false);
    }
  };

  return (
    <Dialog open busy={busy} title={t('chat.secret.dialogTitle')} onClose={onClose}>
      <form className="stack vault-form" onSubmit={submit} noValidate autoComplete="off">
        {failed && <Notice tone="error">{failed}</Notice>}
        <fieldset className="plain-fieldset stack-8">
          <legend className="label">{t('chat.secret.saveAs')}</legend>
          {(['apiKey', 'login', 'note'] as const).map((one) => (
            <label key={one} className="check">
              <input type="radio" name={`${ids}-kind`} checked={kind === one} onChange={() => setKind(one)} />
              <span>
                {t(`vault.kinds.${one}.one`)}
                <span className="supporting"> · {t(`chat.secret.${one}Hint`)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <TextField
          id={`${ids}-title`}
          label={t('vault.form.title')}
          hint={t('vault.form.titleHint')}
          problem={problem('title')}
          value={title}
          onChange={setTitle}
        />
        {kind !== 'note' && (
          <TextField
            id={`${ids}-address`}
            label={kind === 'login' ? t('vault.login.website') : t('vault.form.address')}
            hint={kind === 'login' ? undefined : t('vault.form.addressHint')}
            problem={problem('address')}
            value={address}
            onChange={setAddress}
            input={{ dir: 'ltr', inputMode: 'url' }}
          />
        )}
        {kind === 'login' && (
          <TextField
            id={`${ids}-username`}
            label={t('vault.login.username')}
            problem={null}
            value={username}
            onChange={setUsername}
            input={{ dir: 'ltr', autoCapitalize: 'off', spellCheck: false }}
          />
        )}
        <TextField
          id={`${ids}-secret`}
          label={
            kind === 'apiKey'
              ? t('vault.form.key')
              : kind === 'login'
                ? t('vault.login.password')
                : t('vault.note.text')
          }
          problem={problem(kind === 'apiKey' ? 'key' : kind === 'login' ? 'password' : 'text')}
          value={secret}
          onChange={setSecret}
          input={{ type: peek ? 'text' : 'password', dir: 'ltr', spellCheck: false, className: 'input vault-mono' }}
          after={<Peek peek={peek} onToggle={() => setPeek(!peek)} />}
        />
        {kind === 'login' && http.shown && <HttpWarning />}
        <Foot busy={busy} anyway={kind === 'login' && http.shown} onClose={onClose} />
      </form>
    </Dialog>
  );
}
