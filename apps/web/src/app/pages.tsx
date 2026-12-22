import type { AiDefaultsView, AssistantView } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useOutletContext } from 'react-router';
import { api } from '../api';
import { Loading } from '../components/loading';
import { MeetForm } from '../setup/step-assistant';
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
  const first = assistants.data?.[0];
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
  const created = useRef<AssistantView | null>(null);
  if (!space) return <FirstSpace />;
  if (defaults.isPending) return <Loading label={t('pages.gettingReady')} page />;
  return (
    <div className="page stack-24">
      <h1>{t('pages.newAssistant')}</h1>
      <MeetForm
        saved={null}
        aiReady={Boolean(defaults.data?.defaults)}
        intro={t('pages.newAssistantIntro', { space: space.name })}
        submitLabel={t('pages.createAssistant')}
        suggestName={false}
        save={async (body) => {
          created.current = await api<AssistantView>('POST', `/api/spaces/${space.id}/assistants`, body);
          await queryClient.invalidateQueries({ queryKey: ['assistants', space.id] });
        }}
        onNext={() => created.current && navigate(`/s/${space.id}/a/${created.current.id}`)}
        onBack={() => navigate(-1)}
      />
    </div>
  );
}
