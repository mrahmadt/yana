import type { AiDefaultsView, AssistantView } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useOutletContext } from 'react-router';
import { api } from '../api';
import { Loading } from '../components/loading';
import { PageHead } from '../components/page-head';
import { LoadProblem } from '../components/page-state';
import { SetUpSuggested } from '../plugins/suggested';
import { type ChosenPlugins, MeetForm } from '../setup/step-assistant';
import { useAssistants } from './data';
import type { ShellContext } from './shell';
import { FirstSpace } from './shell';

// A space's address opens its main assistant.
export function SpaceHome() {
  const { t } = useTranslation();
  const { space } = useOutletContext<ShellContext>();
  const assistants = useAssistants(space?.id);
  if (!space) return <FirstSpace />;
  if (assistants.isPending) return <Loading shape="chat" label={t('pages.openingAssistant')} page />;
  if (!assistants.data)
    return (
      <LoadProblem
        error={assistants.error}
        whole
        busy={assistants.isFetching}
        onRetry={() => void assistants.refetch()}
      />
    );
  const first = assistants.data[0];
  if (!first) return <Navigate to={`/s/${space.id}/new-assistant`} replace />;
  return <Navigate to={`/s/${space.id}/a/${first.id}`} replace />;
}

export function NewAssistantPage() {
  const { t } = useTranslation();
  const { space } = useOutletContext<ShellContext>();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const defaults = useQuery({
    queryKey: ['ai', 'defaults'],
    queryFn: () => api<AiDefaultsView>('GET', '/api/ai/defaults'),
  });
  const assistants = useAssistants(space?.id);
  const created = useRef<AssistantView | null>(null);
  const [setUp, setSetUp] = useState<ChosenPlugins & { assistant: AssistantView }>();
  if (!space) return <FirstSpace />;
  if (setUp)
    return (
      <div className="page">
        <SetUpSuggested
          {...setUp}
          doneLabel={t('plugins.suggested.toChat')}
          heading={(title, intro) => <PageHead title={title} intro={intro} />}
          onDone={() => navigate(`/s/${space.id}/a/${setUp.assistant.id}`)}
        />
      </div>
    );
  if (defaults.isPending || assistants.isPending) return <Loading label={t('pages.gettingReady')} page />;
  return (
    <div className="page meet-page stack-24">
      <PageHead title={t('pages.newAssistant')} intro={t('pages.newAssistantIntro')} />
      <MeetForm
        saved={null}
        aiReady={Boolean(defaults.data?.defaults)}
        others={assistants.data ?? []}
        save={async (body) => {
          created.current = await api<AssistantView>('POST', `/api/spaces/${space.id}/assistants`, body);
          await queryClient.invalidateQueries({ queryKey: ['assistants', space.id] });
        }}
        onNext={(plugins) => {
          if (!created.current) return;
          if (plugins.chosen.length + plugins.late.length > 0) setSetUp({ ...plugins, assistant: created.current });
          else navigate(`/s/${space.id}/a/${created.current.id}`);
        }}
        onBack={() => navigate(-1)}
      />
    </div>
  );
}
