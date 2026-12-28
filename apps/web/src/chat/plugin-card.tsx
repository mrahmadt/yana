import type { PluginSuggestionCard as Card, PluginSuggestionStates } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Button } from '../components/ui';
import { EnableSuggestion, SuggestedIcon, SuggestionNeeds, useSuggested } from '../plugins/suggested';
import { AskEnd, AskShell } from './ask-shell';

// A plugin the assistant suggests, where its call would be in the reply: why, what connecting it takes, Enable and
// Ignore. It waits while the person keeps chatting, and once answered it is one line. It never makes "Needs you".
// `run`: it came with a routine's report.
// `run`: under a routine's report. `went`: the assistant went on by itself once it was enabled.
export function PluginCard({
  card,
  assistantId,
  run,
  went,
}: {
  card: Card;
  assistantId: string;
  run?: boolean;
  went?: boolean;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const titleId = useId();
  const queryKey = ['assistant', assistantId, 'plugin-suggestions'];
  const states = useQuery({
    queryKey,
    queryFn: () => api<PluginSuggestionStates>('GET', `/api/assistants/${assistantId}/plugin-suggestions`),
  });
  const { plugin } = useSuggested(card);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = async (decision: 'enable' | 'ignore') => {
    await api('POST', `/api/assistants/plugin-suggestions/${card.id}`, { decision });
    await queryClient.invalidateQueries({ queryKey });
  };
  const ignore = async () => {
    setBusy(true);
    setError(null);
    try {
      await answer('ignore');
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  if (states.isPending) return null;
  const name = { name: <bdi /> };
  const status = states.data?.[card.id] ?? 'waiting';
  // Given to the assistant in the settings, it needs no answer either.
  if (status !== 'waiting' || plugin?.assistants.includes(assistantId))
    return (
      <li className="tool-line">
        <span role="status">
          <Trans
            i18nKey={
              status === 'ignored'
                ? 'plugins.suggested.ignoredName'
                : run
                  ? 'plugins.suggested.enabledRun'
                  : went
                    ? 'plugins.suggested.enabledWent'
                    : 'plugins.suggested.enabled'
            }
            values={{ name: card.name }}
            components={name}
          />
        </span>
      </li>
    );
  return (
    <li className="tool-line approval">
      <AskShell
        id={titleId}
        logo={<SuggestedIcon suggestion={card} small={false} />}
        title={<Trans i18nKey="plugins.suggested.enableTitle" values={{ name: card.name }} components={name} />}
      >
        <div className="tight">
          <p dir="auto">{card.reason}</p>
          <SuggestionNeeds suggestion={card} />
        </div>
        <AskEnd error={error} notes={[t('plugins.suggested.waits')]}>
          <EnableSuggestion
            suggestion={card}
            assistantId={assistantId}
            label={t('plugins.suggested.enable')}
            variant="primary"
            disabled={busy}
            onEnabled={() => answer('enable')}
            onError={setError}
          />
          <Button busy={busy} onClick={() => void ignore()}>
            {t('plugins.suggested.ignore')}
          </Button>
        </AskEnd>
      </AskShell>
    </li>
  );
}
