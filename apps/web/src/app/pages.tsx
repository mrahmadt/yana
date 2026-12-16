import { type AiDefaultsView, type AssistantView, activityOf } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Navigate, useNavigate, useOutletContext, useParams } from 'react-router';
import { api, errorText } from '../api';
import { ChatView } from '../chat/chat-view';
import { AssistantMark } from '../components/kite';
import { Loading } from '../components/loading';
import { ConfirmDialog, RowMenu } from '../components/overlay';
import { PhotoSheet } from '../components/photo-picker';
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
  const { me, space } = useOutletContext<ShellContext>();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const assistant = useQuery({
    queryKey: ['assistant', assistantId],
    queryFn: () => api<AssistantView>('GET', `/api/assistants/${assistantId}`),
  });
  // What it is doing, and its photo, as the sidebar has them: kept up to date by the chats' events.
  const listed = useAssistants(space?.id).data?.find((item) => item.id === assistantId);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [photoSheet, setPhotoSheet] = useState(false);

  if (assistant.isPending) return <Loading shape="chat" label="Opening the chat…" kite={listed?.kite} page />;
  if (!assistant.data || !space) return <Notice tone="error">{assistant.error?.message ?? 'Not found'}</Notice>;
  const view = listed ?? assistant.data;
  const words = ACTIVITY_WORDS[activityOf(view.newest)];

  const run = async (method: string, path: string, after?: () => void, body?: unknown) => {
    setError(null);
    try {
      await api(method, path, body);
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
        <AssistantMark key={view.id} assistant={view} size="small" />
        <h1>{view.name}</h1>
        {view.isMain && <span className="badge">Main</span>}
        {words && <span className="supporting">{words}</span>}
        <span className="grow" />
        <RowMenu
          label={`Options for ${view.name}`}
          items={[
            { label: view.photo ? 'Change photo' : 'Add a photo', onSelect: () => setPhotoSheet(true) },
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
      </header>
      <PhotoSheet
        open={photoSheet}
        onClose={() => setPhotoSheet(false)}
        photo={view.photo}
        title={`Photo of ${view.name}`}
        onChange={(photo) => void run('PATCH', `/api/assistants/${view.id}`, undefined, { photo })}
      />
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
