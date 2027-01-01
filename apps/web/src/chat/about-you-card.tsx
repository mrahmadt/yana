import type { AboutYouCard as Card, ChatMessage } from '@app/contracts';
import { UserRoundPen, UserRoundPlus } from 'lucide-react';
import { useContext, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, errorText } from '../api';
import { Button } from '../components/ui';
import { isolate } from '../i18n/format';
import { Approvals } from './approval-card';
import { AskEnd, AskShell } from './ask-shell';

// Answers a card: the reply as it is now, or the line to show on the card (409: already answered, the line to change is
// gone, too long, a code; 404: gone).
export async function answerAboutYou(
  id: string,
  decision: 'add' | 'dismiss',
  request: typeof api = api,
): Promise<{ message: ChatMessage } | { line: string }> {
  try {
    return await request<{ message: ChatMessage }>('POST', `/api/about-you-suggestions/${id}`, { decision });
  } catch (cause) {
    return { line: errorText(cause) };
  }
}

// A suggestion for the person's About you, where its call would be in the reply: the line to add, or the line that goes
// and the line that comes, with Add (Change) and Dismiss. It waits while the person keeps chatting, and once answered it
// is one line. It never makes "Needs you".
export function AboutYouCard({
  card,
  writer,
  initial,
}: {
  card: Card;
  // In a group, the member that suggests.
  writer?: string;
  // For a test: the state while an answer is on its way, or after a refusal.
  initial?: { busy?: 'add' | 'dismiss' | null; error?: string | null };
}) {
  const { t } = useTranslation();
  const chat = useContext(Approvals);
  const titleId = useId();
  const [busy, setBusy] = useState<'add' | 'dismiss' | null>(initial?.busy ?? null);
  const [error, setError] = useState<string | null>(initial?.error ?? null);
  const change = card.replaces !== undefined;
  const text = { text: <bdi /> };
  const name = isolate(writer ?? chat?.name ?? '');

  if (card.decision)
    return (
      <li className="tool-line">
        <span className="row" role="status">
          {card.decision === 'added' ? (
            <>
              <span>
                <Trans
                  i18nKey={change ? 'chat.aboutYou.changed' : 'chat.aboutYou.added'}
                  values={{ content: card.content }}
                  components={text}
                />
              </span>
              <Link to="/settings/account/about-you">{t('settings.pages.account.aboutYou')}</Link>
            </>
          ) : (
            t(card.kept ? 'chat.aboutYou.dismissedKept' : 'chat.aboutYou.dismissed', { name })
          )}
        </span>
      </li>
    );

  const answer = async (decision: 'add' | 'dismiss') => {
    if (busy || !chat?.merge) return;
    setBusy(decision);
    setError(null);
    const result = await answerAboutYou(card.id, decision);
    if ('message' in result) return chat.merge(result.message);
    // The card stays answerable with the server's line above its buttons; the chat is read again for how it stands.
    setError(result.line);
    setBusy(null);
    chat.reload();
  };
  return (
    <li className="tool-line approval">
      <AskShell
        id={titleId}
        icon={change ? UserRoundPen : UserRoundPlus}
        title={t(
          change ? 'chat.aboutYou.changeTitle' : card.kept ? 'chat.aboutYou.shareTitle' : 'chat.aboutYou.addTitle',
        )}
      >
        {change && (
          <div className="tight">
            <span className="label">{t('chat.aboutYou.now')}</span>
            <p className="reminder-text" dir="auto">
              {card.replaces}
            </p>
          </div>
        )}
        <div className="tight">
          {change && <span className="label">{t('chat.aboutYou.instead')}</span>}
          <p className="reminder-text" dir="auto">
            {card.content}
          </p>
        </div>
        <AskEnd
          error={error}
          notes={
            card.kept
              ? [
                  t(change ? 'chat.aboutYou.keptChange' : 'chat.aboutYou.keptAdd', { name }),
                  t('chat.aboutYou.waitsKept'),
                ]
              : [t('chat.aboutYou.everyone'), t(change ? 'chat.aboutYou.waitsChange' : 'chat.aboutYou.waitsAdd')]
          }
        >
          <Button variant="primary" busy={busy === 'add'} disabled={!!busy} onClick={() => void answer('add')}>
            {t(change ? 'chat.aboutYou.change' : 'chat.aboutYou.add')}
          </Button>
          <Button busy={busy === 'dismiss'} disabled={!!busy} onClick={() => void answer('dismiss')}>
            {t('chat.aboutYou.dismiss')}
          </Button>
        </AskEnd>
      </AskShell>
    </li>
  );
}
