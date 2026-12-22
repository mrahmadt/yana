import { type LoginInput, LoginInputSchema, loginProblems, type ToolCall, type VaultLoginAsk } from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ApiError, api, errorText } from '../api';
import { Peek, TextField } from '../app/vault-card';
import { Button } from '../components/ui';
import { answerAndReload } from './approval-card';

// A card on which the assistant asks the person for a site's login. It goes straight to the vault; the chat and the
// assistant get only the saved login's id. A login of the site that the assistant may not use is named, with its page:
// once that is changed there, it can be used from here.
export function LoginAskCard({
  call,
  name,
  reload,
}: {
  call: ToolCall & { approval: NonNullable<ToolCall['approval']> & { loginAsk: VaultLoginAsk } };
  name: string;
  reload: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const ids = useId();
  const ask = call.approval.loginAsk;
  const [username, setUsername] = useState(ask.username);
  const [password, setPassword] = useState('');
  const [peek, setPeek] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const host = URL.parse(ask.address)?.host.replace(/^www\./, '') ?? ask.address;

  const send = async (how: string, answer: { login: LoginInput } | { use: string }) => {
    setError(null);
    setBusy(how);
    try {
      await api('POST', `/api/spaces/${ask.spaceId}/vault/asks/${call.approval.id}`, answer);
      void queryClient.invalidateQueries({ queryKey: ['vault', ask.spaceId] });
      reload();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : errorText(cause));
      setBusy(null);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const login: LoginInput = { title: ask.title, address: ask.address, username: username.trim(), password };
    const [problem] = Object.values(loginProblems(LoginInputSchema.parse(login), null));
    if (problem) {
      setError(t(`vault.problems.${problem}`));
      return;
    }
    await send('save', { login });
  };

  const notNow = async () => {
    setBusy('deny');
    const refused = await answerAndReload(call.approval.id, 'deny', reload);
    if (refused) {
      setError(refused);
      setBusy(null);
    }
  };

  return (
    <li className="tool-line approval">
      <section className="approval-card" aria-labelledby={`${ids}-title`}>
        <form className="stack-8" onSubmit={submit} noValidate autoComplete="off">
          <div className="approval-head">
            <KeyRound size={18} className="approval-icon" aria-hidden="true" />
            <div className="approval-text">
              <p className="approval-title" id={`${ids}-title`}>
                <Trans
                  i18nKey="chat.loginAsk.title"
                  values={{ name, host }}
                  components={{ name: <bdi />, host: <bdi dir="ltr" /> }}
                />
              </p>
              <p className="supporting" dir="auto">
                {ask.reason}
              </p>
              {ask.kept.map((one) => (
                <div key={one.id} className="stack-8">
                  <p>
                    {t(one.expired ? 'chat.loginAsk.expired' : 'chat.loginAsk.kept', { name, title: one.title })}{' '}
                    <Link to={`/settings/space/${ask.spaceId}/vault/${one.id}`}>{t('chat.loginAsk.open')}</Link>
                  </p>
                  <div>
                    <Button
                      busy={busy === one.id}
                      disabled={busy !== null}
                      onClick={() => void send(one.id, { use: one.id })}
                    >
                      {t('chat.loginAsk.use', { title: one.title })}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <TextField
            id={`${ids}-username`}
            label={t('vault.login.username')}
            problem={null}
            value={username}
            onChange={setUsername}
            input={{ dir: 'ltr', autoCapitalize: 'off', spellCheck: false }}
          />
          <TextField
            id={`${ids}-password`}
            label={t('vault.login.password')}
            hint={t('chat.loginAsk.hint', { name })}
            problem={null}
            value={password}
            onChange={setPassword}
            input={{ type: peek ? 'text' : 'password', dir: 'ltr', spellCheck: false, className: 'input vault-mono' }}
            after={<Peek peek={peek} onToggle={() => setPeek(!peek)} />}
          />
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          <p className="supporting">{t('chat.codeAsk.messageCounts')}</p>
          <div className="approval-actions">
            <Button type="submit" variant="primary" busy={busy === 'save'} disabled={busy !== null}>
              {t('chat.keyAsk.save')}
            </Button>
            <Button busy={busy === 'deny'} disabled={busy !== null} onClick={() => void notNow()}>
              {t('chat.keyAsk.notNow')}
            </Button>
          </div>
        </form>
      </section>
    </li>
  );
}
