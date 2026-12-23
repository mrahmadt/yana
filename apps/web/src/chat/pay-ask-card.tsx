import type { PayAsk, ToolCall } from '@app/contracts';
import { CreditCard } from 'lucide-react';
import { useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Button } from '../components/ui';
import { answerAndReload } from './approval-card';

// The card before a press that pays: the site, the total and the button as Yana read them from the page, and what the
// assistant says it buys. One Allow is one press.
export function PayAskCard({
  call,
  name,
  reload,
}: {
  call: ToolCall & { approval: NonNullable<ToolCall['approval']> & { payAsk: PayAsk } };
  name: string;
  reload: () => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const { host, button, total, reason } = call.approval.payAsk;
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answer = async (decision: 'allow' | 'deny') => {
    setBusy(decision);
    setError(null);
    const refused = await answerAndReload(call.approval.id, decision, reload);
    if (refused) {
      setError(refused);
      setBusy(null);
    }
  };
  return (
    <li className="tool-line approval">
      <section className="approval-card" aria-labelledby={titleId}>
        <div className="stack-8">
          <div className="approval-head">
            <CreditCard size={18} className="approval-icon" aria-hidden="true" />
            <div className="approval-text">
              <p className="approval-title" id={titleId}>
                <Trans
                  i18nKey="chat.payAsk.title"
                  values={{ name, host }}
                  components={{ name: <bdi />, host: <bdi dir="ltr" /> }}
                />
              </p>
              <p className="supporting" dir="auto">
                {t('chat.cardAsk.says', { name, reason })}
              </p>
            </div>
          </div>
          <dl className="pay-facts">
            <div>
              <dt>{t('chat.payAsk.total')}</dt>
              <dd className={total ? 'pay-total' : undefined}>
                {total ? <bdi>{total}</bdi> : t('chat.payAsk.noTotal')}
              </dd>
            </div>
            <div>
              <dt>{t('chat.payAsk.button')}</dt>
              <dd>
                <bdi>{button}</bdi>
              </dd>
            </div>
          </dl>
          <p className="supporting">{t('chat.payAsk.read')}</p>
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          <p className="supporting">{t('chat.codeAsk.messageCounts')}</p>
          <div className="approval-actions">
            <Button
              variant="primary"
              busy={busy === 'allow'}
              disabled={busy !== null}
              onClick={() => void answer('allow')}
            >
              {t('chat.payAsk.allow')}
            </Button>
            <Button busy={busy === 'deny'} disabled={busy !== null} onClick={() => void answer('deny')}>
              {t('chat.codeAsk.notNow')}
            </Button>
          </div>
        </div>
      </section>
    </li>
  );
}
