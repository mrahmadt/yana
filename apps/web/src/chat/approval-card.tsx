import type { ChatMessage, ToolCall } from '@app/contracts';
import { Hand } from 'lucide-react';
import { createContext, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { ApiError, api, errorText } from '../api';
import { Button } from '../components/ui';
import { formatDate } from '../i18n/format';
import { OwnPluginIcon } from '../plugins/own-icon';
import { AskDetail, AskEnd, AskShell, asQuestion } from './ask-shell';

// What a card needs from the chat it is in: the assistant's name, and reading the chat again.
export const Approvals = createContext<{
  name: string;
  reload: () => void;
  // Puts a message as the server answered it into the chat (an answered About you card).
  merge?: (message: ChatMessage) => void;
  // Sends a message of the person; false when it was not sent. `to`: in a group, the reply that it answers.
  say?: (text: string, to?: string) => Promise<boolean>;
} | null>(null);

// Answers a request for approval: 204, or the server's line ("This request was already answered.").
type Decision = 'allow' | 'always' | 'deny' | 'computer';

export const answerApproval = (id: string, decision: Decision, request: typeof api = api) =>
  request('POST', `/api/approvals/${id}`, { decision });

// Answers, then reads the chat again whatever happened: the card turns into the call's line, or shows how the request
// stands. Returns the line to show on the card when the answer was refused.
export async function answerAndReload(
  id: string,
  decision: Decision,
  reload: () => void,
  request: typeof api = api,
): Promise<string | null> {
  let error: string | null = null;
  try {
    await answerApproval(id, decision, request);
  } catch (cause) {
    error = cause instanceof ApiError ? cause.message : errorText(cause);
  }
  reload();
  return error;
}

// A call that waits for the person's approval, where its line would be in the reply: what the assistant wants to do,
// written by Yana's code, and Allow once or Deny; a card for a plugin tool or a vault item also offers Always allow, or says why an allowed
// tool asks again. Once answered, the call is an ordinary line again.
export function ApprovalCard({
  call,
  name,
  reload,
  initial,
}: {
  call: ToolCall & { approval: NonNullable<ToolCall['approval']> };
  name: string;
  reload: () => void;
  // For a test: the state while an answer is on its way, or after a refusal.
  initial?: { busy?: Decision | null; error?: string | null };
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const [busy, setBusy] = useState<Decision | null>(initial?.busy ?? null);
  const [error, setError] = useState<string | null>(initial?.error ?? null);
  const { certAsk } = call.approval;
  const answer = async (decision: Decision) => {
    setBusy(decision);
    setError(null);
    // Answered already, or no longer waiting: the line says so, and the chat shows how it stands. An answer that
    // went through keeps the card busy until the call's line replaces it.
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
        icon={Hand}
        logo={call.plugin && <OwnPluginIcon plugin={call.plugin} />}
        title={
          certAsk ? (
            <Trans
              i18nKey="chat.certAsk.title"
              values={{ host: certAsk.host }}
              components={{ host: <bdi dir="ltr" /> }}
            />
          ) : (
            <Trans
              i18nKey="chat.approval.title"
              values={{ action: asQuestion(call.approval.action) }}
              components={{ action: <bdi /> }}
            />
          )
        }
        from={<Trans i18nKey="chat.approval.from" values={{ name }} components={{ name: <bdi /> }} />}
      >
        {certAsk && <p>{t(certAsk.changed ? 'chat.certAsk.changed' : 'chat.certAsk.text')}</p>}
        {call.approval.vaultUse === 'run' ? (
          // The whole command, as the server's shell gets it.
          <pre className="ask-command vault-mono" dir="ltr">
            {call.approval.detail}
          </pre>
        ) : (
          call.approval.detail && <AskDetail detail={call.approval.detail} />
        )}
        {call.approval.unsure && <p className="supporting">{t('chat.approval.unsure')}</p>}
        {call.approval.again && (
          <p className="supporting">
            {t(
              call.approval.vaultUse === 'run'
                ? 'chat.approval.runAgain'
                : call.approval.vaultUse
                  ? 'chat.approval.vaultAgain'
                  : 'chat.approval.again',
            )}
          </p>
        )}
        <AskEnd
          error={error}
          notes={[
            certAsk && t('chat.certAsk.after'),
            call.approval.always &&
              (call.approval.vaultUse
                ? t(`chat.approval.vault.${call.approval.vaultUse}`, { name })
                : t('chat.approval.alwaysText')),
            call.approval.until
              ? t('chat.approval.until', {
                  at: formatDate(call.approval.until, { dateStyle: 'medium', timeStyle: 'short' }),
                })
              : t('chat.approval.messageCounts'),
          ]}
        >
          <Button
            variant="primary"
            busy={busy === 'allow'}
            disabled={busy !== null}
            onClick={() => void answer('allow')}
          >
            {t(certAsk ? 'chat.certAsk.allow' : call.approval.saves ? 'common.save' : 'chat.approval.allow')}
          </Button>
          {call.approval.always && (
            <Button busy={busy === 'always'} disabled={busy !== null} onClick={() => void answer('always')}>
              {t('chat.approval.always')}
            </Button>
          )}
          <Button busy={busy === 'deny'} disabled={busy !== null} onClick={() => void answer('deny')}>
            {t('chat.approval.deny')}
          </Button>
        </AskEnd>
      </AskShell>
    </li>
  );
}
