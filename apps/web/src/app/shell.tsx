import type { Me, SpaceView } from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Menu, PanelLeftClose, Plus, X } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Navigate, Outlet, useLocation, useOutletContext, useParams } from 'react-router';
import type { AccessPause } from '../chat/events';
import { AuthFrame } from '../components/auth-frame';
import { AppLoading, Button, Logo, Notice } from '../components/ui';
import { startDirect } from '../direct';
import { useSession, useSetupStatus } from '../hooks';
import { NeedsSetupLink } from '../pages/home';
import { AiPermission } from '../phone/ai-permission';
import { LightClock, PhoneRegistration, useStrip } from '../phone/bridge';
import { IconActions } from '../phone/icon-actions';
import { LocationQuestion } from '../phone/location-question';
import { lastChat } from '../phone/start';
import { TwoStepStep } from '../setup/step-basics';
import { ActivityFeed } from './activity';
import { CornerCards } from './corner-card';
import { lastSpace, menuHidden, settingsReturn, useBackupsAttention, useMe, useUpdatesAttention } from './data';
import { swipeOpensMenu, useMenuSwipe } from './menu-swipe';
import { NewSpaceDialog } from './new-space';
import { SecurityNotice } from './security-notice';
import { SettingsNav } from './settings-nav';
import { AccountMenu, Sidebar, SpaceMark } from './sidebar';

export type ShellContext = { me: Me; space: SpaceView | null; drawerButton: ReactNode; accessPaused: boolean };

// The space a page belongs to: the one in the address, else the last one used, else the first.
function currentSpace(me: Me, id: string | undefined): SpaceView | null {
  return (
    me.spaces.find((space) => space.id === id) ??
    me.spaces.find((space) => space.id === lastSpace.get()) ??
    me.spaces[0] ??
    null
  );
}

// The signed-in frame: the side with the space and its assistants (or the settings menu), and the page beside it. On a
// narrow screen the side opens as a drawer.
export function AppShell() {
  const { t } = useTranslation();
  const status = useSetupStatus();
  const session = useSession();
  const me = useMe(session.user?.id, session.pending);
  const location = useLocation();
  const { spaceId, assistantId } = useParams();
  const [drawer, setDrawer] = useState<string | null>(null);
  const [hidden, setHidden] = useState(menuHidden.get);
  const [pause, setPause] = useState<AccessPause | null>(null);
  const menu = useRef<HTMLElement>(null);
  useMenuSwipe(menu, swipeOpensMenu(location.pathname, location.search), (open) =>
    setDrawer(open ? location.pathname : null),
  );
  const isNarrow = useSyncExternalStore(
    onNarrowChange,
    () => narrow().matches,
    () => false,
  );
  const strip = useStrip();
  const settingsMode = location.pathname.startsWith('/settings');
  // On a phone the settings menu is a page of its own (SettingsHome).
  const menuPage = /^\/settings\/?$/.test(location.pathname);
  const space = me.data && me.data.user.id === session.user?.id ? currentSpace(me.data, spaceId) : null;

  useEffect(() => {
    if (space && !settingsMode) {
      lastSpace.set(space.id);
      settingsReturn.set(location.pathname);
      lastChat.see(location.pathname);
    }
  }, [space, settingsMode, location.pathname]);

  // The drawer belongs to the page it was opened on: coming back to that page does not open it again.
  useEffect(() => setDrawer((page) => (page === location.pathname ? page : null)), [location.pathname]);

  if (status.isPending || session.pending) return <AppLoading />;
  if (status.data?.state === 'needs-admin') return <NeedsSetupLink />;
  if (!session.user && session.failed) return <Unreachable onRetry={session.refetch} />;
  if (!session.user) return <Navigate to={`/sign-in?next=${encodeURIComponent(location.pathname)}`} replace />;
  if (status.data?.state === 'in-progress' && session.user.role === 'admin') return <Navigate to="/setup" replace />;
  if (me.isPending) return <AppLoading />;
  if (!me.data || me.data.user.id !== session.user.id) return <Unreachable busy={me.isFetching} onRetry={me.refetch} />;
  if (me.data.mfaRequired && !me.data.user.twoFactorEnabled) return <RequiredTwoStep />;
  if (spaceId && space && space.id !== spaceId) return <Navigate to={`/s/${space.id}`} replace />;

  const open = drawer === location.pathname;
  // On a wide screen the menu stands beside the page, or is hidden until the person shows it again. Never in the
  // settings, whose menu is the way between their pages.
  const hide = (value: boolean) => {
    menuHidden.set(value);
    flushSync(() => setHidden(value));
    // The button that was pressed is gone: the other one takes the focus.
    for (const button of document.querySelectorAll<HTMLElement>('.drawer-button, .drawer-close > button'))
      if (button.getClientRects().length) button.focus();
  };
  const drawerButton = (
    <button
      type="button"
      className="icon-button drawer-button"
      aria-label={t('shell.openMenu')}
      title={t('shell.openMenu')}
      onClick={() => (isNarrow ? setDrawer(location.pathname) : hide(false))}
    >
      <Menu size={18} aria-hidden="true" />
    </button>
  );
  const side: ReactNode = settingsMode ? (
    <SettingsNav
      me={me.data}
      space={space}
      // The assistant whose settings are open, or whose chat the settings were opened from.
      assistantId={assistantId ?? /\/a\/([^/]+)/.exec(settingsReturn.get() ?? '')?.[1]}
    />
  ) : space ? (
    <Sidebar me={me.data} space={space} />
  ) : (
    <NoSpaceSide me={me.data} />
  );

  return (
    <div className={`app ${hidden && !isNarrow && !settingsMode ? 'menu-hidden' : ''}`}>
      <ActivityFeed onPause={setPause} />
      <DirectWay key={me.data.user.id} />
      <PhoneRegistration />
      <LightClock on={strip || (isNarrow && !menuPage)} />
      <IconActions spaceId={space?.id} />
      <LocationQuestion />
      <AiPermission me={me.data} />
      <a className="skip-link button" href="#main">
        {t('shell.skip')}
      </a>
      <div className={`drawer-backdrop ${open ? 'open' : ''}`} aria-hidden="true" onClick={() => setDrawer(null)} />
      <aside
        ref={menu}
        className={`sidebar ${open ? 'open' : ''} ${menuPage ? 'whole' : ''}`}
        onClick={(event) => {
          // To another page the drawer closes by itself, with the page it is on.
          const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
          if (link?.pathname === location.pathname) setDrawer(null);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setDrawer(null);
        }}
      >
        {(isNarrow ? !menuPage : !settingsMode) && (
          <div className="row spread drawer-close">
            <span />
            <button
              type="button"
              className="icon-button"
              aria-label={t(isNarrow ? 'shell.closeMenu' : 'shell.hideMenu')}
              title={t(isNarrow ? 'shell.closeMenu' : 'shell.hideMenu')}
              onClick={() => (isNarrow ? setDrawer(null) : hide(true))}
            >
              {isNarrow ? (
                <X size={18} aria-hidden="true" />
              ) : (
                <PanelLeftClose size={18} className="flip-rtl" aria-hidden="true" />
              )}
            </button>
          </div>
        )}
        {side}
      </aside>
      <div className="app-main">
        <div className="mobile-bar">
          {drawerButton}
          {space && !settingsMode ? (
            <>
              <SpaceMark space={space} />
              <span className="label">{space.name}</span>
            </>
          ) : (
            <span className="label">{settingsMode ? t('settings.title') : me.data.serverName}</span>
          )}
        </div>
        {pause && (
          <Notice tone="warning">
            <p>{pause.message}</p>
            <div>
              <Button onClick={pause.retry}>{t('shell.checkAccess')}</Button>
            </div>
          </Notice>
        )}
        {me.data.user.role === 'admin' && <SecurityNotice userId={me.data.user.id} />}
        <CornerCards userId={me.data.user.id} space={space} />
        <main id="main" tabIndex={-1} className="page-area">
          <Outlet context={{ me: me.data, space, drawerButton, accessPaused: Boolean(pause) } satisfies ShellContext} />
        </main>
      </div>
    </div>
  );
}

// The direct way at home, for as long as this person is let in.
function DirectWay() {
  useEffect(startDirect, []);
  return null;
}

const narrow = () => window.matchMedia('(max-width: 47.99rem)');

function onNarrowChange(tell: () => void) {
  const query = narrow();
  query.addEventListener('change', tell);
  return () => query.removeEventListener('change', tell);
}

// Settings, before a page is chosen: on a phone only the menu, which fills the screen. Beside the menu on a wider
// screen, a page that needs the admin's attention, or the space's.
export function SettingsHome() {
  const { me, space } = useOutletContext<ShellContext>();
  const admin = me.user.role === 'admin';
  const backups = useBackupsAttention(admin);
  const updates = useUpdatesAttention(admin);
  if (useSyncExternalStore(onNarrowChange, () => narrow().matches)) return null;
  const page = backups
    ? 'server/backups'
    : updates
      ? 'server/updates'
      : space
        ? `space/${space.id}/details`
        : 'account/profile';
  return <Navigate to={`/settings/${page}`} replace />;
}

// Before the app has the person's account: the server is off, busy or out of reach.
function Unreachable({ busy, onRetry }: { busy?: boolean; onRetry: () => unknown }) {
  const { t } = useTranslation();
  return (
    <AuthFrame title={t('pageState.unreachable')} text={t('pageState.unreachableText')}>
      <Button variant="primary" busy={busy} onClick={() => void onRetry()}>
        {t('pageState.tryAgain')}
      </Button>
    </AuthFrame>
  );
}

function NoSpaceSide({ me }: { me: Me }) {
  return (
    <>
      <Logo />
      <div className="menu-art" />
      <div className="menu-bar">
        <AccountMenu me={me} />
      </div>
    </>
  );
}

// A person without spaces: their first one, with its main assistant.
export function FirstSpace() {
  const { t } = useTranslation();
  const [making, setMaking] = useState(false);
  return (
    <div className="chat-empty">
      <h1>{t('shell.firstSpaceTitle')}</h1>
      <p className="supporting">{t('shell.firstSpaceText')}</p>
      <button type="button" className="button primary" onClick={() => setMaking(true)}>
        <Plus size={16} aria-hidden="true" />
        {t('newSpace.title')}
      </button>
      <NewSpaceDialog open={making} onClose={() => setMaking(false)} />
    </div>
  );
}

// The admin requires two-step sign-in, and this account has none yet.
function RequiredTwoStep() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const session = useSession();
  return (
    <AuthFrame title={t('shell.twoStepTitle')} text={t('shell.twoStepText')}>
      <TwoStepStep
        required
        onNext={async () => {
          await session.refetch();
          await queryClient.invalidateQueries({ queryKey: ['me'] });
        }}
      />
    </AuthFrame>
  );
}
