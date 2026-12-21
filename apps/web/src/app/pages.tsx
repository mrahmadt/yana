import { type AiDefaultsView, type AssistantView, type SpaceView, stateOf, teamLabels } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, FolderOpen, Monitor, MonitorX, Settings } from 'lucide-react';
import { lazy, Suspense, useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate, useOutletContext, useParams } from 'react-router';
import { api } from '../api';
import { ChatView } from '../chat/chat-view';
import type { Mentionable } from '../chat/mention-menu';
import { OpenScreen } from '../chat/needs-you-card';
import { useChat } from '../chat/use-chat';
import { AssistantMark } from '../components/kite';
import { Loading } from '../components/loading';
import { RowMenu } from '../components/overlay';
import { Button, Notice } from '../components/ui';
import { MeetForm } from '../setup/step-assistant';
import { activityWords } from './activity';
import { useAssistants } from './data';
import { useSavedMarks } from './saved-replies';
import type { ShellContext } from './shell';
import { FirstSpace } from './shell';

// The screen view and noVNC load when the screen is first opened.
const ScreenPanel = lazy(() => import('../chat/screen-panel').then((module) => ({ default: module.ScreenPanel })));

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

export function AssistantPage() {
  const { t } = useTranslation();
  const { assistantId = '' } = useParams();
  const { me, space } = useOutletContext<ShellContext>();
  // Keep the sidebar's lists subscribed while switching chats within the same space.
  const assistants = useAssistants(space?.id).data;
  const listed = assistants?.find((item) => item.id === assistantId);
  // The main assistant's chat names the space's other assistants with "@": the server's list, in its order.
  const team = useMemo(() => {
    if (!listed?.isMain || !assistants) return undefined;
    const others = assistants.filter((item) => item.id !== listed.id).slice(0, 20);
    const labels = teamLabels(others.map((item) => item.name));
    return others.map((item, index) => ({
      id: item.id,
      label: labels[index] ?? item.name,
      about: item.about.trim().split('\n')[0] ?? '',
    }));
  }, [assistants, listed]);
  const saved = useSavedMarks({ userId: me.user.id, spaceId: space?.id ?? '' });
  if (!space || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(assistantId))
    return <Notice tone="error">{t('common.notFound')}</Notice>;
  return (
    <AssistantChat
      key={`${me.user.id}:${space.id}:${assistantId}`}
      assistantId={assistantId}
      space={space}
      listed={listed}
      saved={saved}
      team={team}
    />
  );
}

function AssistantChat({
  assistantId,
  space,
  listed,
  saved,
  team,
}: {
  assistantId: string;
  space: SpaceView;
  listed: AssistantView | undefined;
  saved: ReturnType<typeof useSavedMarks>;
  team: Mentionable[] | undefined;
}) {
  const { t } = useTranslation();
  const { drawerButton } = useOutletContext<ShellContext>();
  const navigate = useNavigate();
  // Load both on the same visit, but show messages only once the assistant matches the space.
  const chat = useChat(assistantId, space.id);
  // The screen panel: closed, open, or open for a Needs you (in control, with I'm done).
  const [screen, setScreen] = useState<null | { needsYou?: { id: string; reason: string } }>(null);
  const assistant = useQuery({
    queryKey: ['assistant', assistantId],
    queryFn: () => api<AssistantView>('GET', `/api/assistants/${assistantId}`),
  });
  if (assistant.isPending) return <Loading shape="chat" label={t('pages.openingChat')} kite={listed?.kite} page />;
  if (!assistant.data || assistant.data.spaceId !== space.id)
    return <Notice tone="error">{assistant.error?.message ?? t('common.notFound')}</Notice>;
  const view = listed ?? assistant.data;
  const words = activityWords(stateOf(view.newest));
  const detail = words ?? (view.isMain ? t('assistantSettings.profile.mainTitle') : null);

  return (
    <>
      <header className="page-head chat-head">
        {drawerButton}
        <AssistantMark key={view.id} assistant={view} size="small" />
        <div className="chat-title">
          <h1>{view.name}</h1>
          <div className="supporting chat-subtitle">
            {detail ? (
              <Trans
                i18nKey="pages.chatSubtitle"
                values={{ space: space.name, detail }}
                components={{ space: <bdi className="nav-name" /> }}
              />
            ) : (
              <bdi className="nav-name">{space.name}</bdi>
            )}
          </div>
        </div>
        {view.isMain && <span className="badge">{t('pages.main')}</span>}
        {view.computerProblem && (
          <Link
            to={`/settings/assistant/${view.id}/computer`}
            className="computer-problem"
            aria-label={t('assistantSettings.computer.problemMark')}
            title={t('assistantSettings.computer.problemMark')}
          >
            <MonitorX size={16} aria-hidden="true" />
            <span className="computer-problem-words">{t('assistantSettings.computer.problemMark')}</span>
          </Link>
        )}
        {words && <span className="supporting">{words}</span>}
        <span className="grow" />
        {view.computerOn && (
          <button
            type="button"
            className="icon-button"
            aria-label={t('screen.open')}
            title={t('screen.open')}
            onClick={() => setScreen({})}
          >
            <Monitor size={18} aria-hidden="true" />
          </button>
        )}
        <RowMenu
          label={t('pages.optionsFor', { name: view.name })}
          items={[
            {
              label: t('files.open'),
              icon: <FolderOpen size={18} aria-hidden="true" />,
              onSelect: () => navigate(`/s/${space.id}/a/${view.id}/files`),
            },
            ...(saved.data?.some((mark) => mark.assistantId === view.id)
              ? [
                  {
                    label: t('savedReplies.title'),
                    icon: <Bookmark size={18} aria-hidden="true" />,
                    onSelect: () => navigate(`/s/${space.id}/saved-replies?assistant=${view.id}`),
                  },
                ]
              : []),
            {
              label: t('pages.settings'),
              icon: <Settings size={18} aria-hidden="true" />,
              onSelect: () => navigate(`/settings/assistant/${view.id}/profile`),
            },
          ]}
        />
      </header>
      {view.computerOn && screen && (
        <Suspense fallback={null}>
          <ScreenPanel
            key={screen.needsYou?.id ?? 'screen'}
            assistant={view}
            open
            needsYou={screen.needsYou}
            onClose={() => setScreen(null)}
          />
        </Suspense>
      )}
      {saved.isError && !saved.data && (
        <Notice tone="error">
          <p>{t('savedReplies.loadFailed')}</p>
          <Button onClick={() => void saved.refetch()} busy={saved.isFetching}>
            {t('chat.tryAgain')}
          </Button>
        </Notice>
      )}
      <OpenScreen.Provider value={view.computerOn ? (needsYou) => setScreen({ needsYou }) : null}>
        <ChatView assistant={view} marks={saved.data} chat={chat} team={team} />
      </OpenScreen.Provider>
    </>
  );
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

export function ComingLater({ title, text }: { title: string; text: string }) {
  const { t } = useTranslation();
  return (
    <div className="page stack">
      <h1>{title}</h1>
      <p className="supporting">{text}</p>
      <Notice>
        <p>{t('pages.later')}</p>
      </Notice>
    </div>
  );
}
