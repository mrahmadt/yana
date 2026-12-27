import { type LoginInput, LoginInputSchema, loginProblems, type ToolCall, type VaultLoginAsk } from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ApiError, api, errorText } from '../api';
import { Peek, TextField } from '../app/vault-card';
import { HttpWarning, useHttpWarning } from '../app/vault-parts';
import { Button } from '../components/ui';
import { answerAndReload } from './approval-card';
import { AskEnd, AskFacts, AskShell } from './ask-shell';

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
  const http = useHttpWarning(ask);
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
    const login: LoginInput = {
      title: ask.title,
      address: ask.address,
      username: username.trim(),
      password,
      unencrypted: http.accepted,
    };
    const [problem] = Object.values(loginProblems(LoginInputSchema.parse(login), null));
    if (problem === 'addressUnencrypted') return http.warn();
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
      <AskShell
        id={`${ids}-title`}
        icon={KeyRound}
        title={<Trans i18nKey="chat.loginAsk.title" values={{ host }} components={{ host: <bdi dir="ltr" /> }} />}
        from={<Trans i18nKey="chat.approval.from" values={{ name }} components={{ name: <bdi /> }} />}
        onSubmit={submit}
      >
        <AskFacts facts={[{ name: t('chat.cardAsk.why'), value: <span dir="auto">{ask.reason}</span> }]} />
        {ask.kept.length > 0 && (
          <ul className="ask-kept">
            {ask.kept.map((one) => (
              <li key={one.id}>
                <p className="grow">
                  {t(one.expired ? 'chat.loginAsk.expired' : 'chat.loginAsk.kept', { name, title: one.title })}{' '}
                  <Link to={`/settings/space/${ask.spaceId}/vault/${one.id}`}>{t('chat.loginAsk.open')}</Link>
                </p>
                <Button
                  busy={busy === one.id}
                  disabled={busy !== null}
                  onClick={() => void send(one.id, { use: one.id })}
                >
                  {t('chat.loginAsk.use', { title: one.title })}
                </Button>
              </li>
            ))}
          </ul>
        )}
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
        {http.shown && <HttpWarning />}
        <AskEnd error={error} notes={[t('chat.codeAsk.messageCounts')]}>
          <Button type="submit" variant="primary" busy={busy === 'save'} disabled={busy !== null}>
            {t(http.shown ? 'vault.unencrypted.save' : 'chat.keyAsk.save')}
          </Button>
          <Button busy={busy === 'deny'} disabled={busy !== null} onClick={() => void notNow()}>
            {t('chat.keyAsk.notNow')}
          </Button>
        </AskEnd>
      </AskShell>
    </li>
  );
}
