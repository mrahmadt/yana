import { plainCode, type ToolCall } from '@app/contracts';
import { CreditCard } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { ApiError, api, errorText } from '../api';
import { Button } from '../components/ui';
import { answerAndReload, answerApproval } from './approval-card';

// The card before a payment card of the vault is filled in on a site: every time. When its security code is not saved,
// the person types it here; it is typed into the site once and not kept.
export function CardAskCard({
  call,
  name,
  reload,
}: {
  call: ToolCall & {
    approval: NonNullable<ToolCall['approval']> & { cardAsk: { host: string; reason: string; cvc: boolean } };
  };
  name: string;
  reload: () => void;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const { host, reason, cvc } = call.approval.cardAsk;
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (cvc && !/^\d{3,4}$/.test(plainCode(code))) {
      setError(t('vault.problems.cvcNotValid'));
      return;
    }
    setError(null);
    setBusy('allow');
    try {
      if (cvc) await api('POST', `/api/approvals/${call.approval.id}/code`, { code });
      else await answerApproval(call.approval.id, 'allow');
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
            <CreditCard size={18} className="approval-icon" aria-hidden="true" />
            <div className="approval-text">
              <p className="approval-title" id={`${ids}-title`}>
                <Trans
                  i18nKey="chat.approval.title"
                  values={{ name, action: call.approval.action }}
                  components={{ name: <bdi /> }}
                />
              </p>
              {call.approval.detail && <p className="supporting">{call.approval.detail}</p>}
              <p className="supporting" dir="auto">
                {t('chat.cardAsk.says', { name, reason })}
              </p>
              <p className="supporting">{t('chat.cardAsk.after', { name })}</p>
            </div>
          </div>
          {cvc && (
            <div className="field">
              <label className="label" htmlFor={`${ids}-code`}>
                {t('chat.cardAsk.cvc')}
              </label>
              <input
                id={`${ids}-code`}
                className="input vault-mono"
                dir="ltr"
                autoComplete="off"
                inputMode="numeric"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                maxLength={8}
                value={code}
                aria-describedby={`${ids}-hint`}
                onChange={(event) => setCode(event.target.value)}
              />
              <p id={`${ids}-hint`} className="supporting">
                {t('chat.cardAsk.hint', { host })}
              </p>
            </div>
          )}
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          <p className="supporting">{t('chat.codeAsk.messageCounts')}</p>
          <div className="approval-actions">
            <Button type="submit" variant="primary" busy={busy === 'allow'} disabled={busy !== null}>
              {t('chat.approval.allow')}
            </Button>
            <Button busy={busy === 'deny'} disabled={busy !== null} onClick={() => void notNow()}>
              {t('chat.codeAsk.notNow')}
            </Button>
          </div>
        </form>
      </section>
    </li>
  );
}
