import { plainCode, type ToolCall } from '@app/contracts';
import { KeyRound, Monitor } from 'lucide-react';
import { type FormEvent, useContext, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { ApiError, api, errorText } from '../api';
import { Button } from '../components/ui';
import { answerAndReload } from './approval-card';
import { OpenScreen } from './needs-you-card';

// A card on which the assistant asks the person for a one-time code that a site sent them. The code is typed into the
// site from the server; the chat and the assistant never get it. Or the person types it on the assistant's computer.
export function CodeAskCard({
  call,
  name,
  reload,
}: {
  call: ToolCall & { approval: NonNullable<ToolCall['approval']> & { codeAsk: { host: string } } };
  name: string;
  reload: () => void;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const { host } = call.approval.codeAsk;
  const openScreen = useContext(OpenScreen);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'send' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!plainCode(code)) {
      setError(t('chat.codeAsk.missing'));
      return;
    }
    setError(null);
    setBusy('send');
    try {
      await api('POST', `/api/approvals/${call.approval.id}/code`, { code });
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : errorText(cause));
      setBusy(null);
    }
    reload();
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
        <form className="stack-8" onSubmit={submit} noValidate>
          <div className="approval-head">
            <KeyRound size={18} className="approval-icon" aria-hidden="true" />
            <div className="approval-text">
              <p className="approval-title" id={`${ids}-title`}>
                <Trans
                  i18nKey="chat.codeAsk.title"
                  values={{ name, host }}
                  components={{ name: <bdi />, host: <bdi dir="ltr" /> }}
                />
              </p>
              {call.approval.detail && (
                <p className="supporting" dir="auto">
                  {call.approval.detail}
                </p>
              )}
            </div>
          </div>
          <div className="field">
            <label className="label" htmlFor={`${ids}-code`}>
              {t('chat.codeAsk.code')}
            </label>
            <input
              id={`${ids}-code`}
              className="input vault-mono"
              dir="ltr"
              autoComplete="one-time-code"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              maxLength={100}
              value={code}
              aria-describedby={`${ids}-hint`}
              onChange={(event) => setCode(event.target.value)}
            />
            <p id={`${ids}-hint`} className="supporting">
              {t('chat.codeAsk.hint', { name, host })}
            </p>
          </div>
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          <p className="supporting">{t('chat.codeAsk.messageCounts')}</p>
          <div className="approval-actions">
            <Button type="submit" variant="primary" busy={busy === 'send'} disabled={busy !== null}>
              {t('chat.codeAsk.continue')}
            </Button>
            {openScreen && (
              <Button
                disabled={busy !== null}
                onClick={() =>
                  openScreen({
                    id: call.approval.id,
                    reason: t('chat.codeAsk.onScreen', { host }),
                    decision: 'computer',
                  })
                }
              >
                <Monitor size={18} aria-hidden="true" />
                {t('chat.codeAsk.computer')}
              </Button>
            )}
            <Button busy={busy === 'deny'} disabled={busy !== null} onClick={() => void notNow()}>
              {t('chat.codeAsk.notNow')}
            </Button>
          </div>
        </form>
      </section>
    </li>
  );
}
