import type { AiDefaultsView, AssistantView } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Navigate, useNavigate, useOutletContext, useParams } from 'react-router';
import { api, errorText } from '../api';
import { ChatView } from '../chat/chat-view';
import { Kite } from '../components/kite';
import { ConfirmDialog, RowMenu } from '../components/overlay';
import { Loading, Notice } from '../components/ui';
import { MeetForm } from '../setup/step-assistant';
import { useAssistants } from './data';
import type { ShellContext } from './shell';
import { FirstSpace } from './shell';

// A space's address opens its main assistant.
export function SpaceHome() {
  const { space } = useOutletContext<ShellContext>();
  const assistants = useAssistants(space?.id);
  if (!space) return <FirstSpace />;
  if (assistants.isPending) return <Loading />;
  const first = assistants.data?.[0];
  if (!first) return <Navigate to={`/s/${space.id}/new-assistant`} replace />;
  return <Navigate to={`/s/${space.id}/a/${first.id}`} replace />;
}

export function AssistantPage() {
  const { assistantId = '' } = useParams();
  const { me, space } = useOutletContext<ShellContext>();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const assistant = useQuery({
    queryKey: ['assistant', assistantId],
    queryFn: () => api<AssistantView>('GET', `/api/assistants/${assistantId}`),
  });
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  if (assistant.isPending) return <Loading />;
  if (!assistant.data || !space) return <Notice tone="error">{assistant.error?.message ?? 'Not found'}</Notice>;
  const view = assistant.data;

  const run = async (method: string, path: string, after?: () => void) => {
    setError(null);
    try {
      await api(method, path);
      await queryClient.invalidateQueries({ queryKey: ['assistants', space.id] });
      await queryClient.invalidateQueries({ queryKey: ['assistant', view.id] });
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      after?.();
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  return (
    <>
      <header className="page-head">
        <Kite kite={view.kite} size="small" />
        <h1>{view.name}</h1>
        {view.isMain && <span className="badge">Main</span>}
        <span className="grow" />
        {(me.memoryMode !== 'off' || !view.isMain) && (
          <RowMenu
            label={`Options for ${view.name}`}
            items={[
              ...(me.memoryMode === 'off'
                ? []
                : [{ label: 'Memory', onSelect: () => navigate(`/s/${space.id}/a/${view.id}/memory`) }]),
              ...(view.isMain
                ? []
                : [
                    { label: 'Make main assistant', onSelect: () => run('POST', `/api/assistants/${view.id}/main`) },
                    { label: 'Delete assistant', danger: true, onSelect: () => setDeleting(true) },
                  ]),
            ]}
          />
        )}
      </header>
      <ConfirmDialog
        open={deleting}
        title={`Delete ${view.name}?`}
        body={<p>Its chat, memory, instructions and About are deleted. This cannot be undone.</p>}
        confirmLabel="Delete assistant"
        onClose={() => setDeleting(false)}
        onConfirm={() => {
          setDeleting(false);
          void run('DELETE', `/api/assistants/${view.id}`, () => navigate(`/s/${space.id}`));
        }}
      />
      {error && <Notice tone="error">{error}</Notice>}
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
  if (defaults.isPending) return <Loading />;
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
