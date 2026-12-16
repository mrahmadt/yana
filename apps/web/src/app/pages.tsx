import { type AiDefaultsView, type AssistantView, activityOf } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Settings } from 'lucide-react';
import { useRef } from 'react';
import { Link, Navigate, useNavigate, useOutletContext, useParams } from 'react-router';
import { api } from '../api';
import { ChatView } from '../chat/chat-view';
import { AssistantMark } from '../components/kite';
import { Loading } from '../components/loading';
import { Notice } from '../components/ui';
import { MeetForm } from '../setup/step-assistant';
import { ACTIVITY_WORDS } from './activity';
import { useAssistants } from './data';
import type { ShellContext } from './shell';
import { FirstSpace } from './shell';

// A space's address opens its main assistant.
export function SpaceHome() {
  const { space } = useOutletContext<ShellContext>();
  const assistants = useAssistants(space?.id);
  if (!space) return <FirstSpace />;
  if (assistants.isPending) return <Loading shape="chat" label="Opening your assistant…" page />;
  const first = assistants.data?.[0];
  if (!first) return <Navigate to={`/s/${space.id}/new-assistant`} replace />;
  return <Navigate to={`/s/${space.id}/a/${first.id}`} replace />;
}

export function AssistantPage() {
  const { assistantId = '' } = useParams();
  const { space } = useOutletContext<ShellContext>();
  const assistant = useQuery({
    queryKey: ['assistant', assistantId],
    queryFn: () => api<AssistantView>('GET', `/api/assistants/${assistantId}`),
  });
  // What it is doing, and its photo, as the sidebar has them: kept up to date by the chats' events.
  const listed = useAssistants(space?.id).data?.find((item) => item.id === assistantId);

  if (assistant.isPending) return <Loading shape="chat" label="Opening the chat…" kite={listed?.kite} page />;
  if (!assistant.data || !space) return <Notice tone="error">{assistant.error?.message ?? 'Not found'}</Notice>;
  const view = listed ?? assistant.data;
  const words = ACTIVITY_WORDS[activityOf(view.newest)];

  return (
    <>
      <header className="page-head">
        <AssistantMark key={view.id} assistant={view} size="small" />
        <h1>{view.name}</h1>
        {view.isMain && <span className="badge">Main</span>}
        {words && <span className="supporting">{words}</span>}
        <span className="grow" />
        <Link
          to={`/settings/assistant/${view.id}/profile`}
          className="icon-button"
          aria-label={`Settings for ${view.name}`}
          title={`Settings for ${view.name}`}
        >
          <Settings size={18} aria-hidden="true" />
        </Link>
      </header>
      <ChatView key={view.id} assistant={view} />
    </>
  );
}

export function NewAssistantPage() {
  const { space } = useOutletContext<ShellContext>();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const defaults = useQuery({
    queryKey: ['ai', 'defaults'],
    queryFn: () => api<AiDefaultsView>('GET', '/api/ai/defaults'),
  });
  const created = useRef<AssistantView | null>(null);
  if (!space) return <FirstSpace />;
  if (defaults.isPending) return <Loading label="Getting ready…" page />;
  return (
    <div className="page stack-24">
      <h1>New assistant</h1>
      <MeetForm
        saved={null}
        aiReady={Boolean(defaults.data?.defaults)}
        intro={`A new assistant in ${space.name}. Your main assistant can hand it work that fits what it does.`}
        submitLabel="Create assistant"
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

export function ComingLater({ title, text }: { title: string; text: string }) {
  return (
    <div className="page stack">
      <h1>{title}</h1>
      <p className="supporting">{text}</p>
      <Notice>
        <p>This comes in a later step.</p>
      </Notice>
    </div>
  );
}
