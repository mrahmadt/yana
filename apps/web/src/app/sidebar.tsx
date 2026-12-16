import type { Me, SpaceView } from '@app/contracts';
import {
  Blocks,
  Check,
  ChevronsUpDown,
  House,
  KeyRound,
  LogOut,
  MessagesSquare,
  Plus,
  Server,
  Settings,
  UserRound,
} from 'lucide-react';
import { useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router';
import { authClient } from '../auth';
import { Kite } from '../components/kite';
import { MenuButton } from '../components/overlay';
import { Loading, Logo } from '../components/ui';
import { spaceTone, useAssistants } from './data';
import { NewSpaceDialog } from './new-space';

export function SpaceMark({ space, large }: { space: Pick<SpaceView, 'id' | 'name' | 'photo'>; large?: boolean }) {
  return (
    <span className={`space-mark tone-${spaceTone(space.id)} ${large ? 'large' : ''}`} aria-hidden="true">
      {space.photo ? <img src={space.photo} alt="" /> : (space.name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

export function PersonMark({ name, photo, large }: { name: string; photo?: string | null; large?: boolean }) {
  return (
    <span className={`person-mark ${large ? 'large' : ''}`} aria-hidden="true">
      {photo ? <img src={photo} alt="" /> : (name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

// The person who is signed in, with the way to their settings and to sign out.
export function AccountMenu({ me }: { me: Me }) {
  const navigate = useNavigate();
  const signOut = async () => {
    await authClient.signOut();
    navigate('/sign-in', { replace: true });
    window.location.reload();
  };
  return (
    <MenuButton
      label={`Account menu for ${me.user.name}`}
      className="nav-row"
      placement="up"
      trigger={
        <>
          <PersonMark name={me.user.name} photo={me.user.photo} />
          <span className="nav-name">{me.user.name}</span>
        </>
      }
    >
      {(close) => (
        <>
          <p className="menu-label">{me.user.email}</p>
          <Link role="menuitem" className="menu-item" to="/settings/account/profile" onClick={close}>
            <UserRound size={16} aria-hidden="true" />
            Your account
          </Link>
          {me.user.role === 'admin' && (
            <Link role="menuitem" className="menu-item" to="/settings/server/people" onClick={close}>
              <Server size={16} aria-hidden="true" />
              Server settings
            </Link>
          )}
          <hr className="menu-separator" />
          <button type="button" role="menuitem" className="menu-item" onClick={signOut}>
            <LogOut size={16} aria-hidden="true" />
            Sign out
          </button>
        </>
      )}
    </MenuButton>
  );
}

function SpaceSwitcher({ me, space }: { me: Me; space: SpaceView }) {
  const navigate = useNavigate();
  const [making, setMaking] = useState(false);
  return (
    <>
      <MenuButton
        label={`Switch space, current: ${space.name}`}
        className="nav-row switcher"
        placement="down"
        trigger={
          <>
            <SpaceMark space={space} />
            <span className="nav-name">{space.name}</span>
            <span className="end">
              <ChevronsUpDown size={16} aria-hidden="true" />
            </span>
          </>
        }
      >
        {(close) => (
          <>
            <p className="menu-label">Your spaces</p>
            {me.spaces.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  close();
                  navigate(`/s/${item.id}`);
                }}
              >
                <SpaceMark space={item} />
                <span className="nav-name">{item.name}</span>
                {item.id === space.id && <Check size={16} aria-label="Current space" />}
              </button>
            ))}
            <hr className="menu-separator" />
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => {
                close();
                setMaking(true);
              }}
            >
              <Plus size={16} aria-hidden="true" />
              New space
            </button>
            <Link role="menuitem" className="menu-item" to={`/settings/space/${space.id}/details`} onClick={close}>
              <Settings size={16} aria-hidden="true" />
              Space settings
            </Link>
          </>
        )}
      </MenuButton>
      <NewSpaceDialog open={making} onClose={() => setMaking(false)} />
    </>
  );
}

export function Sidebar({ me, space }: { me: Me; space: SpaceView }) {
  const assistants = useAssistants(space.id);
  const base = `/s/${space.id}`;
  const many = (assistants.data?.length ?? 0) > 1;
  return (
    <>
      <Logo />
      <SpaceSwitcher me={me} space={space} />
      <nav className="stack-8" aria-label={`${space.name}: assistants and groups`}>
        <p className="nav-section">Assistants</p>
        {assistants.isPending && <Loading />}
        {assistants.data?.map((assistant) => (
          <NavLink
            key={assistant.id}
            to={`${base}/a/${assistant.id}`}
            className="nav-row"
            aria-label={assistant.isMain && many ? `${assistant.name}, main assistant` : undefined}
          >
            <Kite kite={assistant.kite} size="small" />
            <span className="nav-name">{assistant.name}</span>
            {assistant.isMain && many && (
              <span className="end">
                <House size={16} aria-hidden="true" />
              </span>
            )}
          </NavLink>
        ))}
        <NavLink to={`${base}/new-assistant`} className="nav-row dashed">
          <Plus size={16} aria-hidden="true" />
          New assistant
        </NavLink>
        <p className="nav-section">Groups</p>
        <NavLink to={`${base}/groups`} className="nav-row">
          <MessagesSquare size={16} aria-hidden="true" />
          New group
        </NavLink>
      </nav>
      <div className="grow" />
      <hr className="nav-rule" />
      <nav className="stack-8" aria-label={`${space.name} navigation`}>
        <NavLink to={`${base}/plugins`} className="nav-row">
          <Blocks size={16} aria-hidden="true" />
          Plugins
        </NavLink>
        <NavLink to={`/settings/space/${space.id}/vault`} className="nav-row">
          <KeyRound size={16} aria-hidden="true" />
          Vault
        </NavLink>
        <NavLink to={`/settings/space/${space.id}/details`} className="nav-row">
          <Settings size={16} aria-hidden="true" />
          Settings
        </NavLink>
      </nav>
      <hr className="nav-rule" />
      <AccountMenu me={me} />
    </>
  );
}
