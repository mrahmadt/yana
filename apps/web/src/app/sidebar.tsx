import {
  type AssistantState,
  isUnread,
  type LastMessage,
  type Me,
  preview,
  type SpaceView,
  stateOf,
} from '@app/contracts';
import {
  Activity as ActivityIcon,
  Blocks,
  Bookmark,
  Check,
  ChevronsUpDown,
  CircleAlert,
  FolderOpen,
  Hand,
  KeyRound,
  LogOut,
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
import { type CSSProperties, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { listTime } from '../chat/reply-time';
import { AssistantMark } from '../components/kite';
import { Loading } from '../components/loading';
import { MenuButton } from '../components/overlay';
import { Logo } from '../components/ui';
import { i18n } from '../i18n';
import { chooseLook, LOOKS, useLook } from '../look';
import { chooseTheme, savedTheme, type Theme } from '../theme';
import { activityState, activityWords } from './activity';
import { spaceTone, useAssistants, useBackupsAttention, useGroups, useUpdatesAttention } from './data';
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

// The person who is signed in, with the way to their settings, the theme, the look and signing out.
export function AccountMenu({ me }: { me: Me }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [theme, setTheme] = useState<Theme>(savedTheme);
  const look = useLook();
  const signOut = () => navigate('/sign-out', { state: { signOut: true } });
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
          {/* biome-ignore lint/a11y/useSemanticElements: as above. */}
          <div role="group" aria-label={t('sidebar.look.title')} className="segmented menu-segments">
            {LOOKS.map((item) => (
              <button
                key={item}
                type="button"
                role="menuitemradio"
                aria-checked={item === look}
                aria-label={t(`sidebar.look.${item}`)}
                title={t(`sidebar.look.${item}`)}
                className="segment"
                onClick={() => chooseLook(item)}
              >
                <span
                  className="look-swatch"
                  aria-hidden="true"
                  style={
                    {
                      '--swatch': `var(--look-${item}-swatch)`,
                      '--swatch-mark': `var(--look-${item}-swatch-mark)`,
                    } as CSSProperties
                  }
                />
              </button>
            ))}
          </div>
          <hr className="menu-separator" />
          <button type="button" role="menuitem" className="menu-item" onClick={signOut}>
            <LogOut size={16} className="flip-rtl" aria-hidden="true" />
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

// What a chat's row says under its name: what the assistant is doing, else the start of the chat's newest message.
function rowText(last: LastMessage | undefined, state?: AssistantState, writer?: string): string {
  const doing = state && activityWords(state);
  if (doing) return doing;
  const text = last ? preview(last.text) : '';
  if (!last || !text) return '';
  if (last.role === 'user') return i18n.t('sidebar.byYou', { text });
  return writer ? i18n.t('sidebar.byAssistant', { name: writer, text }) : text;
}

// A chat in the side menu: its picture, name and time, with its newest message under them.
function ChatRow({
  to,
  label,
  mark,
  name,
  last,
  timeZone,
  text,
  end,
}: {
  to: string;
  label: string;
  mark: ReactNode;
  name: string;
  last?: LastMessage;
  timeZone?: string;
  text: string;
  end?: ReactNode;
}) {
  return (
    <NavLink to={to} className="nav-row chat-row" aria-label={label}>
      {mark}
      <span className="chat-row-words">
        <span className="chat-row-line">
          <span className="nav-name chat-row-name">{name}</span>
          {last && <time dateTime={last.at}>{listTime(last.at, new Date(), timeZone)}</time>}
        </span>
        {(text || end) && (
          <span className="chat-row-line">
            <bdi className="nav-name chat-row-text">{text}</bdi>
            {end && (
              <span className="end" aria-hidden="true">
                {end}
              </span>
            )}
          </span>
        )}
      </span>
    </NavLink>
  );
}

function SectionHead({ title, add, to }: { title: string; add: string; to: string }) {
  return (
    <div className="nav-section">
      <p>{title}</p>
      <NavLink to={to} className="icon-button" aria-label={add} title={add}>
        <Plus size={18} aria-hidden="true" />
      </NavLink>
    </div>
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
  const separator = t('sidebar.listSeparator');
  const backups = useBackupsAttention(me.user.role === 'admin');
  const updates = useUpdatesAttention(me.user.role === 'admin');
  const settingsLabel = [
    t('settings.title'),
    backups && t('settings.backups.attention'),
    updates && t('settings.updates.attention'),
  ]
    .filter(Boolean)
    .join(separator);
  const places = [
    ...(saved.data?.length ? [{ to: `${base}/saved-replies`, label: t('sidebar.saved'), Icon: Bookmark }] : []),
    { to: `${base}/files`, label: t('files.spaceTitle'), Icon: FolderOpen },
    { to: `${base}/activity`, label: t('runActivity.title'), Icon: ActivityIcon },
    { to: `/settings/space/${space.id}/vault`, label: t('vault.title'), Icon: KeyRound },
    { to: `${base}/plugins`, label: t('plugins.title'), Icon: Blocks },
  ];
  return (
    <>
      <Logo />
      <SpaceSwitcher me={me} space={space} />
      <nav className="chat-rows" aria-label={t('sidebar.assistantsOf', { name: space.name })}>
        <SectionHead title={t('sidebar.assistants')} add={t('sidebar.newAssistant')} to={`${base}/new-assistant`} />
        {assistants.isPending && <Loading shape="rows" label={t('sidebar.loadingAssistants')} />}
        {assistants.data?.map((assistant) => {
          const to = `${base}/a/${assistant.id}`;
          const activity = stateOf(assistant.newest, assistant.routineAsks);
          // The chat that is open says it has been seen as soon as it is.
          const unread = pathname !== to && isUnread(assistant.newest, assistant.read, assistant.routineSeq);
          const text = rowText(assistant.last, activity);
          const words = [
            assistant.name,
            assistant.isMain && many && t('sidebar.state.main'),
            activityState(activity),
            assistant.computerProblem && t('assistantSettings.computer.problemMark'),
            unread && t('sidebar.state.newReply'),
            activity === 'ready' && text,
          ].filter(Boolean);
          const icons = [
            activity === 'needs-you' && <Hand key="needs-you" size={16} className="nav-needs" />,
            activity === 'couldnt-finish' && <CircleAlert key="alert" size={16} className="nav-alert" />,
            activity === 'paused' && <Pause key="paused" size={16} />,
            assistant.computerProblem && <MonitorX key="computer" size={16} className="nav-alert" />,
            unread && <span key="unread" className="unread-dot" />,
          ].filter(Boolean);
          return (
            <ChatRow
              key={assistant.id}
              to={to}
              label={words.join(separator)}
              mark={<AssistantMark assistant={assistant} size="small" />}
              name={assistant.name}
              last={assistant.last}
              timeZone={me.user.timeZone ?? undefined}
              text={text}
              end={icons.length > 0 && icons}
            />
          );
        })}
      </nav>
      <nav className="chat-rows" aria-label={t('groups.listOf', { name: space.name })}>
        <SectionHead title={t('groups.title')} add={t('sidebar.newGroup')} to={`${base}/groups/new`} />
        {groups.data?.map((group) => {
          const to = `${base}/g/${group.id}`;
          // The chat that is open says it has been seen as soon as it is.
          const unread = pathname !== to && isUnread(group.newest, group.read, group.routineSeq);
          const members = group.members.flatMap((id) => assistants.data?.find((item) => item.id === id) ?? []);
          const writer = assistants.data?.find((item) => item.id === group.last?.assistantId)?.name;
          const text = rowText(group.last, undefined, writer);
          return (
            <ChatRow
              key={group.id}
              to={to}
              label={[group.name, unread && t('sidebar.state.newReply'), text].filter(Boolean).join(separator)}
              mark={
                <span className="group-mark" aria-hidden="true">
                  {members.length > 0 ? (
                    members
                      .slice(0, 2)
                      .map((item) => <AssistantMark key={item.id} assistant={{ ...item, newest: null }} size="small" />)
                  ) : (
                    <UsersRound size={16} />
                  )}
                </span>
              }
              name={group.name}
              last={group.last}
              timeZone={me.user.timeZone ?? undefined}
              text={text}
              end={unread && <span className="unread-dot" />}
            />
          );
        })}
      </nav>
      <div className="grow" />
      <hr className="nav-rule" />
      <nav className="nav-tiles" aria-label={t('sidebar.navigation', { name: space.name })}>
        {places.map(({ to, label, Icon }) => (
          <NavLink key={to} to={to} className="nav-tile">
            <Icon size={20} aria-hidden="true" />
            {label}
          </NavLink>
        ))}
      </nav>
      <hr className="nav-rule" />
      <div className="nav-foot">
        <AccountMenu me={me} />
        <NavLink to="/settings" className="icon-button" aria-label={settingsLabel} title={settingsLabel}>
          <Settings size={18} aria-hidden="true" />
          {(backups || updates) && <CircleAlert size={16} className="nav-alert" aria-hidden="true" />}
        </NavLink>
      </div>
    </>
  );
}
