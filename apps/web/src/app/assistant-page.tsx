import {
  type AssistantCounts,
  type AssistantView,
  type SavedReplyMark,
  type SpaceView,
  stateOf,
  teamLabels,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bookmark,
  Brain,
  CalendarClock,
  ClipboardList,
  Folder,
  MessageCircle,
  Monitor,
  MonitorX,
  Settings,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, NavLink, Outlet, useLocation, useOutletContext, useParams } from 'react-router';
import { api } from '../api';
import { ChatView } from '../chat/chat-view';
import type { Mentionable } from '../chat/mention-menu';
import { OpenScreen } from '../chat/needs-you-card';
import { useChat } from '../chat/use-chat';
import { AssistantMark } from '../components/kite';
import { Loading } from '../components/loading';
import { Button, Notice } from '../components/ui';
import { activityWords } from './activity';
import { type AssistantTab, assistantTab, useAssistants } from './data';
import { useSavedMarks } from './saved-replies';
import type { ShellContext } from './shell';

// The screen view and noVNC load when the screen is first opened.
const ScreenPanel = lazy(() => import('../chat/screen-panel').then((module) => ({ default: module.ScreenPanel })));

type AssistantContext = ShellContext & {
  assistant: AssistantView;
  chat: ReturnType<typeof useChat>;
  saved: ReturnType<typeof useSavedMarks>;
  team: Mentionable[] | undefined;
};

// An assistant: its head and tabs, and under them its chat, files, open work, routines or memory.
export function AssistantPage() {
  const { t } = useTranslation();
  const { assistantId = '' } = useParams();
  const context = useOutletContext<ShellContext>();
  const { me, space } = context;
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
    <AssistantFrame
      key={`${me.user.id}:${space.id}:${assistantId}`}
      assistantId={assistantId}
      space={space}
      listed={listed}
      saved={saved}
      team={team}
      context={context}
    />
  );
}

function AssistantFrame({
  assistantId,
  space,
  listed,
  saved,
  team,
  context,
}: {
  assistantId: string;
  space: SpaceView;
  listed: AssistantView | undefined;
  saved: ReturnType<typeof useSavedMarks>;
  team: Mentionable[] | undefined;
  context: ShellContext;
}) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  // Load both on the same visit, but show messages only once the assistant matches the space. The chat stays loaded
  // while another tab is open.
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
  const base = `/s/${space.id}/a/${view.id}`;
  const inChat = pathname.replace(/\/$/, '') === base;
  const words =
    activityWords(stateOf(view.newest)) ??
    (view.isMain ? t('pages.yourMain') : view.about.trim().split('\n')[0]?.trim() || null);
  // The page's own title is the h1 of the other tabs.
  const Name = inChat ? 'h1' : 'p';

  return (
    <>
      <header className="assistant-head">
        <div className="page-head chat-head">
          {context.drawerButton}
          <AssistantMark key={view.id} assistant={view} size="small" />
          <div className="chat-title">
            <Name className="chat-name">{view.name}</Name>
            {words && <bdi className="chat-words nav-name">{words}</bdi>}
          </div>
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
          <div className="chat-actions">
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
            {saved.data?.some((mark: SavedReplyMark) => mark.assistantId === view.id) && (
              <Link
                to={`/s/${space.id}/saved-replies?assistant=${view.id}`}
                className="icon-button"
                aria-label={t('savedReplies.title')}
                title={t('savedReplies.title')}
              >
                <Bookmark size={18} aria-hidden="true" />
              </Link>
            )}
            <Link
              to={`/settings/assistant/${view.id}/profile`}
              className="icon-button"
              aria-label={t('pages.settingsOf', { name: view.name })}
              title={t('pages.settingsOf', { name: view.name })}
            >
              <Settings size={18} aria-hidden="true" />
            </Link>
          </div>
        </div>
        <Tabs base={base} assistant={view} memory={context.me.memoryMode !== 'off'} />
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
      <OpenScreen.Provider value={view.computerOn ? (needsYou) => setScreen({ needsYou }) : null}>
        <div className={inChat ? 'assistant-chat' : 'assistant-tab'}>
          <Outlet context={{ ...context, assistant: view, chat, saved, team } satisfies AssistantContext} />
        </div>
      </OpenScreen.Provider>
    </>
  );
}

// The lists whose length a tab shows.
const COUNTED = ['files', 'open-work', 'routines'];

function Tabs({ base, assistant, memory }: { base: string; assistant: AssistantView; memory: boolean }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const counts = useQuery({
    queryKey: ['assistant-counts', assistant.id],
    queryFn: () => api<AssistantCounts>('GET', `/api/assistants/${assistant.id}/counts`),
    refetchOnMount: 'always',
  }).data;
  // One of the lists was read again, as after an upload or a delete: so are the numbers.
  useEffect(
    () =>
      client.getQueryCache().subscribe((event) => {
        const { queryKey } = event.query;
        if (event.type !== 'updated' || event.action.type !== 'success') return;
        if (COUNTED.includes(String(queryKey[0])) && queryKey.includes(assistant.id))
          void client.invalidateQueries({ queryKey: ['assistant-counts', assistant.id] });
      }),
    [client, assistant.id],
  );
  // On the narrowest screens the tabs scroll: the open one is brought into view.
  const nav = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: another tab is open.
  useEffect(() => {
    nav.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [pathname]);
  const tabs = [
    { path: '', label: t('pages.tabs.chat'), Icon: MessageCircle },
    { path: '/files', label: t('pages.tabs.files'), Icon: Folder, count: counts?.files },
    { path: '/open-work', label: t('settings.pages.assistant.openWork'), Icon: ClipboardList, count: counts?.openWork },
    { path: '/routines', label: t('settings.pages.assistant.routines'), Icon: CalendarClock, count: counts?.routines },
    ...(memory ? [{ path: '/memory', label: t('settings.pages.assistant.memory'), Icon: Brain }] : []),
  ];
  return (
    <nav ref={nav} className="page-tabs" aria-label={t('pages.tabsOf', { name: assistant.name })}>
      {tabs.map(({ path, label, Icon, count }) => (
        <NavLink key={path} to={`${base}${path}`} end className="page-tab">
          <Icon size={16} aria-hidden="true" />
          {label}
          {Boolean(count) && <span className="page-tab-count">{count}</span>}
        </NavLink>
      ))}
    </nav>
  );
}

export function AssistantChatPage() {
  const { t } = useTranslation();
  const { assistant, chat, saved, team } = useOutletContext<AssistantContext>();
  return (
    <>
      {saved.isError && !saved.data && (
        <Notice tone="error">
          <p>{t('savedReplies.loadFailed')}</p>
          <Button onClick={() => void saved.refetch()} busy={saved.isFetching}>
            {t('chat.tryAgain')}
          </Button>
        </Notice>
      )}
      <ChatView assistant={assistant} marks={saved.data} chat={chat} team={team} />
    </>
  );
}

// These pages were in Settings: an address from then, or one that does not know the space, goes to the tab.
export function MovedTab({ tab }: { tab: AssistantTab }) {
  const { t } = useTranslation();
  const { assistantId = '' } = useParams();
  const { search, hash } = useLocation();
  const assistant = useQuery({
    queryKey: ['assistant', assistantId],
    queryFn: () => api<AssistantView>('GET', `/api/assistants/${assistantId}`),
  });
  if (assistant.isPending) return <Loading shape="rows" label={t('pages.openingAssistant')} page />;
  if (!assistant.data) return <Notice tone="error">{assistant.error?.message ?? t('common.notFound')}</Notice>;
  return <Navigate to={`${assistantTab(assistant.data.spaceId, assistantId, tab)}${search}${hash}`} replace />;
}
