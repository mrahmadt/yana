import type { PayAsk, ToolCall } from '@app/contracts';
import { CreditCard } from 'lucide-react';
import { useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Button, Notice } from '../components/ui';
import { answerAndReload } from './approval-card';
import { AskEnd, AskFacts, AskShell } from './ask-shell';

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
      <AskShell
        id={titleId}
        icon={CreditCard}
        tone="pay"
        title={
          <Trans
            i18nKey={total ? 'chat.payAsk.title' : 'chat.payAsk.titleNoTotal'}
            values={{ total, host }}
            components={{ total: <bdi />, host: <bdi dir="ltr" /> }}
          />
        }
        from={
          <Trans
            i18nKey="chat.payAsk.from"
            values={{ name, host }}
            components={{ name: <bdi />, host: <bdi dir="ltr" /> }}
          />
        }
      >
        <AskFacts
          facts={[
            {
              name: t('chat.cardAsk.reason', { name }),
              value: <span dir="auto">{t('common.quoted', { text: reason })}</span>,
            },
            { name: t('chat.payAsk.button'), value: <bdi>{t('common.quoted', { text: button })}</bdi> },
          ]}
        />
        {!total && <Notice tone="warning">{t('chat.payAsk.noTotal')}</Notice>}
        <p className="supporting">{t('chat.payAsk.read')}</p>
        <AskEnd error={error} notes={[t('chat.codeAsk.messageCounts')]}>
          <Button
            variant="primary"
            busy={busy === 'allow'}
            disabled={busy !== null}
            onClick={() => void answer('allow')}
          >
            {total ? t('chat.payAsk.pay', { total }) : t('chat.payAsk.allow')}
          </Button>
          <Button busy={busy === 'deny'} disabled={busy !== null} onClick={() => void answer('deny')}>
            {t('chat.codeAsk.notNow')}
          </Button>
        </AskEnd>
      </AskShell>
    </li>
  );
}
