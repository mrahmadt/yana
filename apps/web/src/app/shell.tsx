import type { Me, SpaceView } from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Menu, Plus, X } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Navigate, Outlet, useLocation, useParams } from 'react-router';
import { AppLoading, Logo, Notice } from '../components/ui';
import { useSession, useSetupStatus } from '../hooks';
import { NeedsSetupLink } from '../pages/home';
import { TwoStepStep } from '../setup/step-basics';
import { ActivityFeed } from './activity';
import { lastSpace, settingsReturn, useMe } from './data';
import { NewSpaceDialog } from './new-space';
import { SettingsNav } from './settings-nav';
import { AccountMenu, Sidebar, SpaceMark } from './sidebar';

export type ShellContext = { me: Me; space: SpaceView | null };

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
  const status = useSetupStatus();
  const session = useSession();
  const me = useMe();
  const location = useLocation();
  const { spaceId, assistantId } = useParams();
  const [drawer, setDrawer] = useState<string | null>(null);
  const settingsMode = location.pathname.startsWith('/settings');
  const space = me.data ? currentSpace(me.data, spaceId) : null;

  useEffect(() => {
    if (space && !settingsMode) {
      lastSpace.set(space.id);
      settingsReturn.set(location.pathname);
    }
  }, [space, settingsMode, location.pathname]);

  if (status.isPending || session.pending) return <AppLoading />;
  if (status.data?.state === 'needs-admin') return <NeedsSetupLink />;
  if (!session.user) return <Navigate to={`/sign-in?next=${encodeURIComponent(location.pathname)}`} replace />;
  if (status.data?.state === 'in-progress' && session.user.role === 'admin') return <Navigate to="/setup" replace />;
  if (me.isPending) return <AppLoading />;
  if (!me.data) return <Notice tone="error">{me.error?.message ?? 'Yana could not load your account.'}</Notice>;
  if (me.data.mfaRequired && !me.data.user.twoFactorEnabled) return <RequiredTwoStep />;
  if (spaceId && space && space.id !== spaceId) return <Navigate to={`/s/${space.id}`} replace />;

  const open = drawer === location.pathname;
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
    <div className="app">
      <ActivityFeed />
      <a className="skip-link button" href="#main">
        Skip to content
      </a>
      {open && <div className="drawer-backdrop" aria-hidden="true" onClick={() => setDrawer(null)} />}
      <aside
        className={`sidebar ${open ? 'open' : ''}`}
        onClick={(event) => {
          if ((event.target as Element).closest('a[href]')) setDrawer(null);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setDrawer(null);
        }}
      >
        {open && (
          <div className="row spread">
            <span />
            <button
              type="button"
              className="icon-button"
              aria-label="Close the menu"
              title="Close the menu"
              onClick={() => setDrawer(null)}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        )}
        {side}
      </aside>
      <div className="app-main">
        <div className="mobile-bar">
          <button
            type="button"
            className="icon-button"
            aria-label="Open the menu"
            title="Open the menu"
            onClick={() => setDrawer(location.pathname)}
          >
            <Menu size={18} aria-hidden="true" />
          </button>
          {space && !settingsMode ? (
            <>
              <SpaceMark space={space} />
              <span className="label">{space.name}</span>
            </>
          ) : (
            <span className="label">{settingsMode ? 'Settings' : me.data.serverName}</span>
          )}
        </div>
        <main id="main" tabIndex={-1} className="page-area">
          <Outlet context={{ me: me.data, space } satisfies ShellContext} />
        </main>
      </div>
    </div>
  );
}

function NoSpaceSide({ me }: { me: Me }) {
  return (
    <>
      <Logo />
      <div className="grow" />
      <AccountMenu me={me} />
    </>
  );
}

// A person without spaces: their first one, with its main assistant.
export function FirstSpace() {
  const [making, setMaking] = useState(false);
  return (
    <div className="chat-empty">
      <h1>Create your first space</h1>
      <p className="supporting">
        A space groups assistants for one part of your life, such as Personal or Work. It starts with a main assistant.
      </p>
      <button type="button" className="button primary" onClick={() => setMaking(true)}>
        <Plus size={16} aria-hidden="true" />
        New space
      </button>
      <NewSpaceDialog open={making} onClose={() => setMaking(false)} />
    </div>
  );
}

// The admin requires two-step sign-in, and this account has none yet.
function RequiredTwoStep() {
  const queryClient = useQueryClient();
  const session = useSession();
  return (
    <main className="auth-frame">
      <Logo />
      <h1>Set up two-step sign-in</h1>
      <p>This server requires two-step sign-in for everyone. Set it up to continue.</p>
      <TwoStepStep
        required
        onNext={async () => {
          await session.refetch();
          await queryClient.invalidateQueries({ queryKey: ['me'] });
        }}
      />
    </main>
  );
}
