import type { ToolCall } from '@app/contracts';
import { Monitor } from 'lucide-react';
import { createContext, useContext, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Button } from '../components/ui';
import { answerAndReload } from './approval-card';

// Opens the assistant's screen panel from the chat; with `needsYou`, in control, with I'm done as its main button, which
// answers the card: with Allow, or `decision`.
export type ScreenFor = { id: string; reason: string; decision?: 'computer' };
export const OpenScreen = createContext<((needsYou?: ScreenFor) => void) | null>(null);

// The assistant asks the person to do a step on its computer: why, the newest picture of its screen in the reply, and
// Take control, I'm done and Skip. A new message counts as Skip. Once answered, the call is an ordinary line again.
export function NeedsYouCard({
  call,
  name,
  reload,
  shot,
}: {
  call: ToolCall & { approval: NonNullable<ToolCall['approval']> };
  name: string;
  reload: () => void;
  // The id of the newest picture of the screen that the reply took before it asked.
  shot?: string;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const openScreen = useContext(OpenScreen);
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reason = call.approval.detail ?? '';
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
        <div className="approval-head">
          <Monitor size={18} className="approval-icon" aria-hidden="true" />
          <div className="approval-text">
            <p className="approval-title" id={titleId}>
              <Trans i18nKey="chat.needsYou.title" values={{ name }} components={{ name: <bdi /> }} />
            </p>
            {reason && (
              <p className="supporting" dir="auto">
                {reason}
              </p>
            )}
          </div>
        </div>
        {shot && (
          <a href={`/api/screen-pictures/${shot}`} target="_blank" rel="noreferrer" className="screen-shot">
            <img
              src={`/api/screen-pictures/${shot}`}
              alt={t('chat.needsYou.picture', { name })}
              width={1280}
              height={800}
            />
          </a>
        )}
        <p className="supporting">{t('chat.needsYou.messageCounts')}</p>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="approval-actions">
          {openScreen && (
            <Button
              variant="primary"
              disabled={busy !== null}
              onClick={() => openScreen({ id: call.approval.id, reason })}
            >
              <Monitor size={18} aria-hidden="true" />
              {t('chat.needsYou.takeControl')}
            </Button>
          )}
          <Button busy={busy === 'allow'} disabled={busy !== null} onClick={() => void answer('allow')}>
            {t('chat.needsYou.done')}
          </Button>
          <Button busy={busy === 'deny'} disabled={busy !== null} onClick={() => void answer('deny')}>
            {t('chat.needsYou.skip')}
          </Button>
        </div>
      </section>
    </li>
  );
}
