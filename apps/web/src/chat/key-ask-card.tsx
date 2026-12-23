import { type ApiKeyInput, ApiKeyInputSchema, apiKeyProblems, type ToolCall, type VaultKeyAsk } from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { ApiError, api, errorText } from '../api';
import { NO_FILL } from '../app/vault-parts';
import { Button } from '../components/ui';
import { answerAndReload } from './approval-card';
import { AskEnd, AskFacts, AskShell } from './ask-shell';

// A card on which the assistant asks the person for an API key. The key is typed here and goes straight to the vault;
// the chat and the assistant get only the saved key's id. A saved key of the same site can be given instead.
export function KeyAskCard({
  call,
  name,
  reload,
}: {
  call: ToolCall & { approval: NonNullable<ToolCall['approval']> & { keyAsk: VaultKeyAsk } };
  name: string;
  reload: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const ids = useId();
  const ask = call.approval.keyAsk;
  const [choice, setChoice] = useState<string>(ask.fits[0]?.id ?? 'new');
  const [title, setTitle] = useState(ask.title);
  const [key, setKey] = useState('');
  const [peek, setPeek] = useState(false);
  const [busy, setBusy] = useState<'save' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const host = URL.parse(ask.address)?.host ?? ask.address;
  const sent =
    ask.sentAs === 'header'
      ? t('vault.sent.header', { name: ask.headerName ?? '' })
      : ask.sentAs === 'basic'
        ? t('vault.sent.basic', { name: ask.basicUser ?? '' })
        : t('vault.sent.bearer');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    let body: { use: string } | { key: ApiKeyInput };
    if (choice === 'new') {
      const input: ApiKeyInput = {
        title: title.trim(),
        address: ask.address,
        key,
        sentAs: ask.sentAs,
        headerName: ask.headerName,
        basicUser: ask.basicUser,
        note: ask.note,
      };
      const [problem] = Object.values(apiKeyProblems(ApiKeyInputSchema.parse(input), false));
      if (problem) {
        setError(t(`vault.problems.${problem}`));
        return;
      }
      body = { key: input };
    } else body = { use: choice };
    setBusy('save');
    try {
      await api('POST', `/api/spaces/${ask.spaceId}/vault/asks/${call.approval.id}`, body);
      void queryClient.invalidateQueries({ queryKey: ['vault', ask.spaceId] });
      reload();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : errorText(cause));
      setBusy(null);
    }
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
        title={<Trans i18nKey="chat.keyAsk.title" values={{ service: ask.title }} components={{ service: <bdi /> }} />}
        from={<Trans i18nKey="chat.approval.from" values={{ name }} components={{ name: <bdi /> }} />}
        onSubmit={submit}
      >
        <AskFacts
          facts={[
            { name: t('chat.cardAsk.why'), value: <span dir="auto">{ask.reason}</span> },
            {
              name: t('chat.keyAsk.sentTo'),
              value: (
                <>
                  <bdi className="vault-mono" dir="ltr">
                    {host}
                  </bdi>
                  <br />
                  <span className="supporting">{sent}</span>
                </>
              ),
            },
          ]}
        />
        {ask.fits.length > 0 && (
          <fieldset className="choice-cards">
            <legend className="label ask-legend">{t('chat.keyAsk.which')}</legend>
            {ask.fits.map((fit) => (
              <label key={fit.id} className="choice-card">
                <input
                  type="radio"
                  name={`${ids}-choice`}
                  checked={choice === fit.id}
                  onChange={() => setChoice(fit.id)}
                />
                <bdi>{t('chat.keyAsk.useSaved', { title: fit.title })}</bdi>
              </label>
            ))}
            <label className="choice-card">
              <input type="radio" name={`${ids}-choice`} checked={choice === 'new'} onChange={() => setChoice('new')} />
              {t('chat.keyAsk.addNew')}
            </label>
          </fieldset>
        )}
        {choice === 'new' && (
          <>
            <div className="field">
              <label className="label" htmlFor={`${ids}-name`}>
                {t('vault.form.title')}
              </label>
              <input
                id={`${ids}-name`}
                className="input"
                dir="auto"
                {...NO_FILL}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
            <div className="field">
              <label className="label" htmlFor={`${ids}-key`}>
                {t('vault.form.key')}
              </label>
              <div className="vault-secret-input">
                <input
                  id={`${ids}-key`}
                  className="input vault-mono"
                  type={peek ? 'text' : 'password'}
                  dir="ltr"
                  spellCheck={false}
                  {...NO_FILL}
                  value={key}
                  aria-describedby={`${ids}-key-hint`}
                  onChange={(event) => setKey(event.target.value)}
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
              <p id={`${ids}-key-hint`} className="supporting">
                {t('chat.keyAsk.keyHint', { name })}
              </p>
            </div>
          </>
        )}
        <AskEnd error={error} notes={[t('chat.approval.messageCounts')]}>
          <Button type="submit" variant="primary" busy={busy === 'save'} disabled={busy !== null}>
            {choice === 'new' ? t('chat.keyAsk.save') : t('chat.keyAsk.use')}
          </Button>
          <Button busy={busy === 'deny'} disabled={busy !== null} onClick={() => void notNow()}>
            {t('chat.keyAsk.notNow')}
          </Button>
        </AskEnd>
      </AskShell>
    </li>
  );
}
