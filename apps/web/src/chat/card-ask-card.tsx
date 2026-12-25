import { plainCode, type ToolCall } from '@app/contracts';
import { CreditCard, IdCard } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { ApiError, api, errorText } from '../api';
import { Button } from '../components/ui';
import { answerAndReload, answerApproval } from './approval-card';
import { AskEnd, AskFacts, AskShell, asQuestion } from './ask-shell';

// The card before a payment card or an identity document of the vault is filled in on a site. For a payment card: every time. When its security code is not saved,
// the person types it here; it is typed into the site once and not kept.
export function CardAskCard({
  call,
  ask: { host, reason, cvc = false },
  document = false,
  name,
  reload,
}: {
  call: ToolCall & {
    approval: NonNullable<ToolCall['approval']>;
  };
  ask: { host: string; reason: string; cvc?: boolean };
  document?: boolean;
  name: string;
  reload: () => void;
}) {
  const { t } = useTranslation();
  const ids = useId();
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
      <AskShell
        id={`${ids}-title`}
        icon={document ? IdCard : CreditCard}
        tone={document ? undefined : 'pay'}
        title={
          <Trans
            i18nKey="chat.approval.title"
            values={{ action: asQuestion(call.approval.action) }}
            components={{ action: <bdi /> }}
          />
        }
        from={<Trans i18nKey="chat.approval.from" values={{ name }} components={{ name: <bdi /> }} />}
        onSubmit={submit}
      >
        <AskFacts
          facts={[
            {
              name: t('chat.cardAsk.reason', { name }),
              value: <span dir="auto">{t('common.quoted', { text: reason })}</span>,
            },
          ]}
        />
        {call.approval.detail && <p>{call.approval.detail}</p>}
        {call.approval.unsure && <p className="supporting">{t('chat.approval.unsure')}</p>}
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
        <AskEnd
          error={error}
          notes={[
            document ? t('chat.docAsk.after', { name, host }) : t('chat.cardAsk.after', { name }),
            t('chat.codeAsk.messageCounts'),
          ]}
        >
          <Button type="submit" variant="primary" busy={busy === 'allow'} disabled={busy !== null}>
            {t('chat.approval.allow')}
          </Button>
          <Button busy={busy === 'deny'} disabled={busy !== null} onClick={() => void notNow()}>
            {t('chat.codeAsk.notNow')}
          </Button>
        </AskEnd>
      </AskShell>
    </li>
  );
}
