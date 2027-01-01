import {
  type AssistantCounts,
  type AssistantView,
  isUnread,
  needsAttention,
  type OpenWorkView,
  type RoutinesView,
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
  LayoutGrid,
  MessageCircle,
  Monitor,
  MonitorX,
  Settings,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, NavLink, Outlet, useLocation, useOutletContext, useParams } from 'react-router';
import { api } from '../api';
import { usesComputer } from '../chat/chat-state';
import { ChatView } from '../chat/chat-view';
import { type Mentionable, mentionable } from '../chat/mentions';
import { type ComputerTab, OpenScreen, type ScreenFor } from '../chat/needs-you-card';
import { useChat } from '../chat/use-chat';
import { AssistantMark } from '../components/kite';
import { Loading } from '../components/loading';
import { MenuButton } from '../components/overlay';
import { Gone, LoadProblem } from '../components/page-state';
import { Button, Notice } from '../components/ui';
import { activityWords } from './activity';
import { type AssistantTab, assistantTab, useAssistants } from './data';
import { earlyChat } from './early';
import { useSavedMarks } from './saved-replies';
import type { ShellContext } from './shell';

// The screen view and noVNC load when the screen is first opened.
const ScreenPanel = lazy(() => import('../chat/screen-panel').then((module) => ({ default: module.ScreenPanel })));

type AssistantContext = ShellContext & {
  assistant: AssistantView;
  chat: ReturnType<typeof useChat>;
  saved: ReturnType<typeof useSavedMarks>;
  team: Mentionable[] | undefined;
  place: { current: number | null };
};

// An assistant: its head and tabs (on a phone a menu in the head), and under them its chat, files, open work, routines or memory.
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
    return others.map((item, index) => mentionable(item, labels[index] ?? item.name));
  }, [assistants, listed]);
  const saved = useSavedMarks({ userId: me.user.id, spaceId: space?.id ?? '' });
  if (!space || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(assistantId))
    return <Gone title={t('pages.assistantGone')} />;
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
  const chat = useChat(assistantId, space.id, context.me.user.id);
  // Where the chat was left when another tab was opened.
  const place = useRef<number | null>(null);
  // The screen panel: closed, open, or open for a Needs you (in control, with I'm done).
  const [screen, setScreen] = useState<null | { needsYou?: ScreenFor; view?: ComputerTab }>(null);
  const assistant = useQuery({
    queryKey: ['assistant', assistantId],
    queryFn: () => {
      const path = `/api/assistants/${assistantId}`;
      return earlyChat.take(path, context.me.user.id, () => api<AssistantView>('GET', path));
    },
  });
  const base = `/s/${space.id}/a/${assistantId}`;
  const pages = usePages(assistantId, base, context.me.memoryMode !== 'off');
  const inChat = pathname.replace(/\/$/, '') === base;
  if (assistant.isPending)
    return inChat ? (
      <Loading shape="chat" label={t('pages.openingChat')} kite={listed?.kite} page />
    ) : (
      <Loading shape="rows" label={t('pages.openingAssistant')} page />
    );
  if (!assistant.data || assistant.data.spaceId !== space.id)
    return (
      <LoadProblem
        error={assistant.error}
        gone={t('pages.assistantGone')}
        whole
        busy={assistant.isFetching}
        onRetry={() => void assistant.refetch()}
      />
    );
  const view = listed ?? assistant.data;
  const words =
    activityWords(stateOf(view.newest, view.routineAsks)) ??
    (view.isMain ? t('pages.yourMain') : view.about.trim().split('\n')[0]?.trim() || null);
  const inUse = usesComputer(chat.messages);
  const computerName = t(inUse ? 'screen.openInUse' : 'screen.open');
  const news = !inChat && isUnread(view.newest, view.read, view.routineSeq);
  const kept = saved.data?.some((mark: SavedReplyMark) => mark.assistantId === view.id);
  const keptPath = `/s/${space.id}/saved-replies?assistant=${view.id}`;
  const settingsPath = `/settings/assistant/${view.id}/profile`;
  // On a phone the tabs are in a menu: the line under the name says which page is open.
  const openPage = inChat ? null : pages.find((page) => pathname.startsWith(page.to) && page.to !== base)?.label;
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
            {words && <bdi className={`chat-words nav-name ${openPage ? 'with-tabs' : ''}`}>{words}</bdi>}
            {openPage && <span className="chat-words nav-name without-tabs">{openPage}</span>}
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
          <div className="chat-actions without-tabs">
            <MenuButton
              label={[
                t('pages.tabsOf', { name: view.name }),
                news && t('sidebar.state.newReply'),
                view.computerOn && inUse && computerName,
              ]
                .filter(Boolean)
                .join(' · ')}
              title={t('pages.tabsOf', { name: view.name })}
              className="icon-button pages-button"
              placement="down"
              trigger={
                <>
                  <LayoutGrid size={18} aria-hidden="true" />
                  {(news || (view.computerOn && inUse)) && <span className="unread-dot" aria-hidden="true" />}
                </>
              }
            >
              {(close) => (
                <>
                  {pages.map(({ to, label, Icon, count, alert }) => (
                    <NavLink key={to} role="menuitem" className="menu-item" to={to} end onClick={close}>
                      <Icon size={16} aria-hidden="true" />
                      <span className="nav-name">{label}</span>
                      {to === base && news && <NewReply />}
                      <TabCount count={count} alert={alert} />
                    </NavLink>
                  ))}
                  <hr className="menu-separator" />
                  {view.computerOn && (
                    <button
                      type="button"
                      role="menuitem"
                      className="menu-item"
                      onClick={() => {
                        close();
                        setScreen({});
                      }}
                    >
                      <Monitor size={16} aria-hidden="true" />
                      {computerName}
                    </button>
                  )}
                  {kept && (
                    <Link role="menuitem" className="menu-item" to={keptPath} onClick={close}>
                      <Bookmark size={16} aria-hidden="true" />
                      {t('savedReplies.title')}
                    </Link>
                  )}
                  <Link role="menuitem" className="menu-item" to={settingsPath} onClick={close}>
                    <Settings size={16} aria-hidden="true" />
                    {t('pages.settings')}
                  </Link>
                </>
              )}
            </MenuButton>
          </div>
          <div className="chat-actions with-tabs">
            {view.computerOn && (
              <button
                type="button"
                className="icon-button computer-button"
                aria-label={computerName}
                title={computerName}
                onClick={() => setScreen({})}
              >
                <Monitor size={18} aria-hidden="true" />
                <span className="computer-button-words">{t('screen.open')}</span>
                {inUse && <span className="unread-dot" aria-hidden="true" />}
              </button>
            )}
            {kept && (
              <Link
                to={keptPath}
                className="icon-button"
                aria-label={t('savedReplies.title')}
                title={t('savedReplies.title')}
              >
                <Bookmark size={18} aria-hidden="true" />
              </Link>
            )}
            <Link
              to={settingsPath}
              className="icon-button"
              aria-label={t('pages.settingsOf', { name: view.name })}
              title={t('pages.settingsOf', { name: view.name })}
            >
              <Settings size={18} aria-hidden="true" />
            </Link>
          </div>
        </div>
        <Tabs pages={pages} name={view.name} news={news} />
      </header>
      {view.computerOn && screen && (
        <Suspense fallback={null}>
          <ScreenPanel
            key={screen.needsYou?.id ?? 'screen'}
            assistant={view}
            open
            needsYou={screen.needsYou}
            view={screen.view}
            onClose={() => setScreen(null)}
          />
        </Suspense>
      )}
      <OpenScreen.Provider value={view.computerOn ? (needsYou, view) => setScreen({ needsYou, view }) : null}>
        <div className={inChat ? 'assistant-chat' : 'assistant-tab'}>
          <Outlet context={{ ...context, assistant: view, chat, saved, team, place } satisfies AssistantContext} />
        </div>
      </OpenScreen.Provider>
    </>
  );
}

// The number beside a tab's name. `alert`: it counts what needs attention, in red.
function TabCount({ count, alert }: { count?: number; alert?: boolean }) {
  const { t } = useTranslation();
  if (!count) return null;
  return (
    <span className={alert ? 'page-tab-count alert' : 'page-tab-count'}>
      {count}
      {alert && <span className="visually-hidden"> {t('routines.groups.attention')}</span>}
    </span>
  );
}

// The number a tab shows, from the list its page has read.
function countOf(key: unknown, data: unknown): Partial<AssistantCounts> | null {
  if (key === 'open-work')
    return { openWork: (data as OpenWorkView).items.filter((item) => item.status === 'open').length };
  if (key === 'routines') {
    return { routineProblems: (data as RoutinesView).routines.filter(needsAttention).length };
  }
  return null;
}

// An assistant's pages, the chat first: its tabs, and on a phone the menu at the top.
function usePages(assistantId: string, base: string, memory: boolean) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const counts = useQuery({
    queryKey: ['assistant-counts', assistantId],
    queryFn: () => api<AssistantCounts>('GET', `/api/assistants/${assistantId}/counts`),
    refetchOnMount: 'always',
  }).data;
  // One of the lists was read again, as after a change or a delete: its number follows.
  useEffect(
    () =>
      client.getQueryCache().subscribe((event) => {
        const { queryKey, state } = event.query;
        if (event.type !== 'updated' || event.action.type !== 'success' || !queryKey.includes(assistantId)) return;
        const count = countOf(queryKey[0], state.data);
        if (count)
          client.setQueryData<AssistantCounts>(['assistant-counts', assistantId], (old) => old && { ...old, ...count });
      }),
    [client, assistantId],
  );
  return [
    { to: base, label: t('pages.tabs.chat'), Icon: MessageCircle },
    { to: `${base}/files`, label: t('pages.tabs.files'), Icon: Folder },
    {
      to: `${base}/open-work`,
      label: t('settings.pages.assistant.openWork'),
      Icon: ClipboardList,
      count: counts?.openWork,
    },
    {
      to: `${base}/routines`,
      label: t('settings.pages.assistant.routines'),
      Icon: CalendarClock,
      count: counts?.routineProblems,
      alert: true,
    },
    ...(memory ? [{ to: `${base}/memory`, label: t('settings.pages.assistant.memory'), Icon: Brain }] : []),
  ];
}

function NewReply() {
  const { t } = useTranslation();
  return (
    <>
      <span className="unread-dot" aria-hidden="true" />
      <span className="visually-hidden">{t('sidebar.state.newReply')}</span>
    </>
  );
}

function Tabs({ pages, name, news }: { pages: ReturnType<typeof usePages>; name: string; news: boolean }) {
  const { t } = useTranslation();
  // Where the tabs do not all fit they scroll: the open one is brought into view.
  const nav = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: another tab is open.
  useEffect(() => {
    nav.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [pathname]);
  return (
    <nav ref={nav} className="page-tabs with-tabs" aria-label={t('pages.tabsOf', { name })}>
      {pages.map(({ to, label, Icon, count, alert }, index) => (
        <NavLink key={to} to={to} end className="page-tab">
          <Icon size={16} aria-hidden="true" />
          {label}
          {index === 0 && news && <NewReply />}
          <TabCount count={count} alert={alert} />
        </NavLink>
      ))}
    </nav>
  );
}

export function AssistantChatPage() {
  const { t } = useTranslation();
  const { assistant, chat, saved, team, place } = useOutletContext<AssistantContext>();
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
      <ChatView assistant={assistant} marks={saved.data} chat={chat} team={team} place={place} />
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
  if (!assistant.data)
    return (
      <LoadProblem
        error={assistant.error}
        gone={t('pages.assistantGone')}
        whole
        busy={assistant.isFetching}
        onRetry={() => void assistant.refetch()}
      />
    );
  return <Navigate to={`${assistantTab(assistant.data.spaceId, assistantId, tab)}${search}${hash}`} replace />;
}
