import { isUnread, type Me, type SpaceView, stateOf } from '@app/contracts';
import {
  Activity as ActivityIcon,
  Blocks,
  Bookmark,
  Check,
  ChevronsUpDown,
  CircleAlert,
  Hand,
  House,
  KeyRound,
  LogOut,
  MessagesSquare,
  Monitor,
  MonitorX,
  Moon,
  Pause,
  Plus,
  Server,
  Settings,
  Sun,
  UserRound,
  UsersRound,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { authClient } from '../auth';
import { AssistantMark } from '../components/kite';
import { Loading } from '../components/loading';
import { MenuButton } from '../components/overlay';
import { Logo } from '../components/ui';
import { chooseTheme, savedTheme, type Theme } from '../theme';
import { activityState } from './activity';
import { spaceTone, useAssistants, useGroups } from './data';
import { NewSpaceDialog } from './new-space';
import { useSavedMarks } from './saved-replies';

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

const themes = [
  { theme: 'light', Icon: Sun },
  { theme: 'dark', Icon: Moon },
  { theme: 'auto', Icon: Monitor },
] as const;

// The person who is signed in, with the way to their settings, the theme and signing out.
export function AccountMenu({ me }: { me: Me }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [theme, setTheme] = useState<Theme>(savedTheme);
  const signOut = async () => {
    await authClient.signOut();
    navigate('/sign-in', { replace: true });
    window.location.reload();
  };
  return (
    <MenuButton
      label={t('sidebar.accountMenu', { name: me.user.name })}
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
            {t('settings.groups.account')}
          </Link>
          {me.user.role === 'admin' && (
            <Link role="menuitem" className="menu-item" to="/settings/server/people" onClick={close}>
              <Server size={16} aria-hidden="true" />
              {t('sidebar.serverSettings')}
            </Link>
          )}
          <hr className="menu-separator" />
          {/* biome-ignore lint/a11y/useSemanticElements: a menu groups its radio items with role="group", not a fieldset. */}
          <div role="group" aria-label={t('sidebar.theme.title')} className="segmented menu-segments">
            {themes.map(({ theme: item, Icon }) => (
              <button
                key={item}
                type="button"
                role="menuitemradio"
                aria-checked={item === theme}
                aria-label={t(`sidebar.theme.${item}`)}
                title={t(`sidebar.theme.${item}`)}
                className="segment"
                onClick={() => {
                  chooseTheme(item);
                  setTheme(item);
                }}
              >
                <Icon size={18} aria-hidden="true" />
              </button>
            ))}
          </div>
          <hr className="menu-separator" />
          <button type="button" role="menuitem" className="menu-item" onClick={signOut}>
            <LogOut size={16} aria-hidden="true" />
            {t('sidebar.signOut')}
          </button>
        </>
      )}
    </MenuButton>
  );
}

function SpaceSwitcher({ me, space }: { me: Me; space: SpaceView }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [making, setMaking] = useState(false);
  return (
    <>
      <MenuButton
        label={t('sidebar.switchSpace', { name: space.name })}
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
            <p className="menu-label">{t('sidebar.yourSpaces')}</p>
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
                {item.id === space.id && <Check size={16} aria-label={t('sidebar.currentSpace')} />}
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
              {t('newSpace.title')}
            </button>
            <Link role="menuitem" className="menu-item" to={`/settings/space/${space.id}/details`} onClick={close}>
              <Settings size={16} aria-hidden="true" />
              {t('sidebar.spaceSettings')}
            </Link>
          </>
        )}
      </MenuButton>
      <NewSpaceDialog open={making} onClose={() => setMaking(false)} />
    </>
  );
}

export function Sidebar({ me, space }: { me: Me; space: SpaceView }) {
  const { t } = useTranslation();
  const assistants = useAssistants(space.id);
  const groups = useGroups(space.id);
  const saved = useSavedMarks({ userId: me.user.id, spaceId: space.id });
  const { pathname } = useLocation();
  const base = `/s/${space.id}`;
  const many = (assistants.data?.length ?? 0) > 1;
  return (
    <>
      <Logo />
      <SpaceSwitcher me={me} space={space} />
      <nav className="stack-8" aria-label={t('sidebar.assistantsOf', { name: space.name })}>
        <p className="nav-section">{t('sidebar.assistants')}</p>
        {assistants.isPending && <Loading shape="rows" label={t('sidebar.loadingAssistants')} />}
        {assistants.data?.map((assistant) => {
          const to = `${base}/a/${assistant.id}`;
          const activity = stateOf(assistant.newest);
          // The chat that is open says it has been seen as soon as it is.
          const unread = pathname !== to && isUnread(assistant.newest, assistant.read, assistant.routineSeq);
          const main = assistant.isMain && many;
          const words = [
            assistant.name,
            main && t('sidebar.state.main'),
            activityState(activity),
            assistant.computerProblem && t('assistantSettings.computer.problemMark'),
            unread && t('sidebar.state.newReply'),
          ].filter(Boolean);
          return (
            <NavLink key={assistant.id} to={to} className="nav-row" aria-label={words.join(t('sidebar.listSeparator'))}>
              <AssistantMark assistant={assistant} size="small" />
              <span className="nav-name">{assistant.name}</span>
              {(main ||
                unread ||
                assistant.computerProblem ||
                activity === 'couldnt-finish' ||
                activity === 'paused' ||
                activity === 'needs-you') && (
                <span className="end" aria-hidden="true">
                  {activity === 'needs-you' && <Hand size={16} className="nav-needs" />}
                  {activity === 'couldnt-finish' && <CircleAlert size={16} className="nav-alert" />}
                  {activity === 'paused' && <Pause size={16} />}
                  {assistant.computerProblem && <MonitorX size={16} className="nav-alert" />}
                  {unread && <span className="unread-dot" />}
                  {main && <House size={16} />}
                </span>
              )}
            </NavLink>
          );
        })}
      </nav>
      {Boolean(groups.data?.length) && (
        <nav className="stack-8" aria-label={t('groups.listOf', { name: space.name })}>
          <p className="nav-section">{t('groups.title')}</p>
          {groups.data?.map((group) => {
            const to = `${base}/g/${group.id}`;
            // The chat that is open says it has been seen as soon as it is.
            const unread = pathname !== to && isUnread(group.newest, group.read);
            return (
              <NavLink
                key={group.id}
                to={to}
                className="nav-row"
                aria-label={[group.name, unread && t('sidebar.state.newReply')]
                  .filter(Boolean)
                  .join(t('sidebar.listSeparator'))}
              >
                <UsersRound size={16} aria-hidden="true" />
                <span className="nav-name">{group.name}</span>
                {unread && (
                  <span className="end" aria-hidden="true">
                    <span className="unread-dot" />
                  </span>
                )}
              </NavLink>
            );
          })}
        </nav>
      )}
      <div className="grow" />
      <hr className="nav-rule" />
      <nav className="stack-8" aria-label={t('sidebar.navigation', { name: space.name })}>
        <NavLink to={`${base}/new-assistant`} className="nav-row">
          <Plus size={16} aria-hidden="true" />
          {t('sidebar.newAssistant')}
        </NavLink>
        <NavLink to={`${base}/groups/new`} className="nav-row">
          <MessagesSquare size={16} aria-hidden="true" />
          {t('sidebar.newGroup')}
        </NavLink>
        {Boolean(saved.data?.length) && (
          <NavLink to={`${base}/saved-replies`} className="nav-row">
            <Bookmark size={16} aria-hidden="true" />
            {t('savedReplies.title')}
          </NavLink>
        )}
        <NavLink to={`${base}/activity`} className="nav-row">
          <ActivityIcon size={16} aria-hidden="true" />
          {t('runActivity.title')}
        </NavLink>
        <NavLink to={`/settings/space/${space.id}/vault`} className="nav-row">
          <KeyRound size={16} aria-hidden="true" />
          {t('vault.title')}
        </NavLink>
        <NavLink to={`${base}/plugins`} className="nav-row">
          <Blocks size={16} aria-hidden="true" />
          {t('plugins.title')}
        </NavLink>
        <NavLink to={`/settings/space/${space.id}/details`} className="nav-row">
          <Settings size={16} aria-hidden="true" />
          {t('settings.title')}
        </NavLink>
      </nav>
      <hr className="nav-rule" />
      <AccountMenu me={me} />
    </>
  );
}
