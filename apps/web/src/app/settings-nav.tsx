import type { AssistantDetail, Me, SpaceView } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import type { ParseKeysWithoutVariables } from 'i18next';
import {
  Activity,
  ArrowLeft,
  AudioLines,
  BadgeCheck,
  Bell,
  Blocks,
  Brain,
  ChartColumn,
  ChartPie,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  CircleAlert,
  CircleUser,
  Cpu,
  DatabaseBackup,
  Gauge,
  Globe,
  Info,
  KeyRound,
  Laptop,
  Lightbulb,
  type LucideIcon,
  MapPin,
  Monitor,
  NotebookPen,
  RadioTower,
  RefreshCw,
  Server,
  ShieldCheck,
  Smartphone,
  SquareUser,
  Users,
} from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, useLocation, useNavigate, useParams } from 'react-router';
import { api } from '../api';
import { AssistantMark } from '../components/kite';
import { MenuButton } from '../components/overlay';
import { i18n } from '../i18n';
import { formatList } from '../i18n/format';
import { lastSpace, settingsReturn, useAssistants, useBackupsAttention, useUpdatesAttention } from './data';
import { AccountMenu, PersonMark, SpaceMark } from './sidebar';

export type SettingsGroup = 'assistant' | 'space' | 'account' | 'server';
// `label`: the key of the page's name in en.json.
// `to`: the address of a page outside its group.
type Page = { path: string; label: ParseKeysWithoutVariables; icon: LucideIcon; to?: string };

export const ASSISTANT_PAGES: Page[] = [
  { path: 'profile', label: 'settings.pages.assistant.profile', icon: SquareUser },
  { path: 'model', label: 'settings.pages.assistant.model', icon: Cpu },
  { path: 'computer', label: 'settings.pages.assistant.computer', icon: Monitor },
  { path: 'plugins', label: 'settings.pages.assistant.plugins', icon: Blocks },
];
export const ACCOUNT_PAGES: Page[] = [
  { path: 'profile', label: 'settings.pages.account.profile', icon: CircleUser },
  { path: 'security', label: 'settings.pages.account.security', icon: ShieldCheck },
  { path: 'about-you', label: 'settings.pages.account.aboutYou', icon: NotebookPen },
  { path: 'places', label: 'settings.pages.account.places', icon: MapPin },
  { path: 'approvals', label: 'settings.pages.account.approvals', icon: BadgeCheck },
  { path: 'notifications', label: 'settings.pages.account.notifications', icon: Bell },
  { path: 'phone', label: 'settings.pages.account.phone', icon: Smartphone },
];
export const SPACE_PAGES: Page[] = [
  { path: 'details', label: 'settings.pages.space.details', icon: Info },
  { path: 'about-you', label: 'settings.pages.space.aboutYou', icon: NotebookPen },
  { path: 'ideas', label: 'settings.pages.space.ideas', icon: Lightbulb },
  { path: 'vault', label: 'settings.pages.space.vault', icon: KeyRound },
  { path: 'usage', label: 'settings.pages.space.usage', icon: ChartColumn },
];
export const SERVER_PAGES: Page[] = [
  { path: 'people', label: 'settings.pages.server.people', icon: Users },
  { path: 'details', label: 'settings.pages.server.details', icon: Server },
  { path: 'status', label: 'settings.pages.server.status', icon: Activity },
  { path: 'ai', label: 'settings.pages.server.ai', icon: AudioLines },
  { path: 'memory', label: 'settings.pages.server.memory', icon: Brain },
  { path: 'search', label: 'settings.pages.server.search', icon: Globe },
  { path: 'effort', label: 'settings.pages.server.effort', icon: Gauge },
  { path: 'computers', label: 'settings.pages.server.computers', icon: Laptop },
  { path: 'plugins', label: 'settings.pages.server.plugins', icon: Blocks },
  { path: 'places', label: 'settings.pages.server.places', icon: MapPin },
  { path: 'remote', label: 'settings.pages.server.remote', icon: RadioTower },
  { path: 'backups', label: 'settings.pages.server.backups', icon: DatabaseBackup },
  { path: 'updates', label: 'settings.pages.server.updates', icon: RefreshCw },
  { path: 'usage', label: 'settings.pages.server.usage', icon: ChartColumn },
  { path: 'analytics', label: 'settings.pages.server.analytics', icon: ChartPie },
  { path: 'about', label: 'settings.pages.server.about', icon: Info },
];

// The person's plugins have their page in a space, so a person without spaces has no row for it.
export function accountPages(space: SpaceView | null): Page[] {
  if (!space) return ACCOUNT_PAGES;
  const plugins: Page = {
    path: 'plugins',
    label: 'settings.pages.account.plugins',
    icon: Blocks,
    to: `/s/${space.id}/plugins`,
  };
  return ACCOUNT_PAGES.flatMap((page) => (page.path === 'approvals' ? [plugins, page] : [page]));
}

// What a group's settings apply to, in the interface's language.
export const groupCaption = (group: SettingsGroup) => i18n.t(`settings.captions.${group}`);

// `label`: what needs attention.
function AttentionMark({ label }: { label: string }) {
  return <CircleAlert size={16} className="nav-alert" role="img" aria-label={label} />;
}

// `alerts`: the pages that need attention, each with what it is about.
function Pages({
  base,
  pages,
  label,
  alerts = {},
}: {
  base: string;
  pages: Page[];
  label: string;
  alerts?: Partial<Record<string, string>>;
}) {
  const { t } = useTranslation();
  return (
    <ul className="list-plain tight" aria-label={label}>
      {pages.map((page) => {
        const alert = alerts[page.path];
        return (
          <li key={page.path}>
            <NavLink to={page.to ?? `${base}/${page.path}`} className="nav-row settings-row">
              <page.icon className="settings-icon" size={16} aria-hidden="true" />
              <span className="grow">{t(page.label)}</span>
              {alert && <AttentionMark label={alert} />}
            </NavLink>
          </li>
        );
      })}
    </ul>
  );
}

// A group of settings: its head opens and closes it, and its pages show under it.
function Group({
  group,
  mark,
  name,
  alert,
  open,
  onToggle,
  children,
}: {
  group: SettingsGroup;
  mark: ReactNode;
  name: string;
  alert?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <section className={`settings-group ${open ? 'open' : ''}`}>
      <button type="button" className="settings-group-head" aria-expanded={open} aria-controls={id} onClick={onToggle}>
        {mark}
        <span className="tight grow">
          <span className="label nav-name">{name}</span>
          <span className="settings-contents nav-name">{t(`settings.contents.${group}`)}</span>
        </span>
        {alert && <AttentionMark label={alert} />}
        {open ? (
          <ChevronDown className="settings-icon" size={16} aria-hidden="true" />
        ) : (
          <ChevronRight className="settings-icon flip-rtl" size={16} aria-hidden="true" />
        )}
      </button>
      <div id={id} className="settings-group-pages" hidden={!open}>
        {children}
      </div>
    </section>
  );
}

// The last row of a group: a menu of the other assistants or spaces.
function Another({ text, children }: { text: string; children: (close: () => void) => ReactNode }) {
  return (
    <MenuButton
      label={text}
      className="nav-row settings-another"
      placement="up"
      trigger={
        <>
          <ChevronsUpDown className="settings-icon" size={16} aria-hidden="true" />
          {text}
        </>
      }
    >
      {children}
    </MenuButton>
  );
}

// One assistant, with what only its settings show.
export function useAssistantDetail(assistantId: string | undefined, userId: string) {
  return useQuery({
    enabled: Boolean(assistantId),
    queryKey: ['assistant', assistantId, userId],
    networkMode: 'always',
    queryFn: () => api<AssistantDetail>('GET', `/api/assistants/${assistantId}`),
  });
}

// Settings mode: the settings menu in the side's place, with the way back to the space at the top. `assistantId`: the
// assistant whose settings are open, or whose chat settings were opened from.
export function SettingsNav({ me, space, assistantId }: { me: Me; space: SpaceView | null; assistantId?: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const admin = me.user.role === 'admin';
  const alerts = {
    backups: useBackupsAttention(admin) ? t('settings.backups.attention') : undefined,
    updates: useUpdatesAttention(admin) ? t('settings.updates.attention') : undefined,
  };
  const back = settingsReturn.get() ?? (space ? `/s/${space.id}` : '/');
  // The assistant whose settings are open; else the one the settings were opened from, when it is in this space; else
  // the space's first assistant. None when the space has no assistants.
  const routeAssistant = useParams().assistantId;
  const assistants = useAssistants(space?.id).data;
  const shownId =
    routeAssistant ?? (assistants?.some((item) => item.id === assistantId) ? assistantId : assistants?.[0]?.id);
  const listed = assistants?.find((item) => item.id === shownId);
  const detail = useAssistantDetail(listed ? undefined : shownId, me.user.id).data;
  const assistant = listed ?? detail;
  // The page open in a group, so that switching keeps it.
  const pageIn = (group: 'assistant' | 'space', fallback: string) =>
    new RegExp(`^/settings/${group}/[^/]+/([^/]+)`).exec(pathname)?.[1] ?? fallback;
  // One group is open: the one of the page that is open (none on the menu's own page on a phone), until the person opens another or closes it.
  const current = (/^\/settings\/([^/]+)/.exec(pathname)?.[1] ?? null) as SettingsGroup | null;
  const [chosen, setChosen] = useState<{ on: string; group: SettingsGroup | null } | null>(null);
  const opened = chosen?.on === pathname ? chosen.group : current;
  const groupProps = (group: SettingsGroup) => ({
    group,
    open: opened === group,
    onToggle: () => setChosen({ on: pathname, group: opened === group ? null : group }),
  });
  return (
    <>
      <NavLink to={back} className="nav-row">
        <ArrowLeft size={16} className="flip-rtl" aria-hidden="true" />
        <span className="nav-name">{space ? t('settings.backTo', { name: space.name }) : t('settings.back')}</span>
      </NavLink>
      <p className="section-title settings-title">{t('settings.title')}</p>
      <nav className="stack-8" aria-label={t('settings.title')}>
        {assistant && (
          <Group
            {...groupProps('assistant')}
            mark={<AssistantMark key={assistant.id} assistant={assistant} size="small" />}
            name={assistant.name}
          >
            <Pages base={`/settings/assistant/${assistant.id}`} pages={ASSISTANT_PAGES} label={assistant.name} />
            {space && assistants && assistants.length > 1 && (
              <Another text={t('settings.anotherAssistant')}>
                {(close) => (
                  <>
                    <p className="menu-label">{t('settings.assistantsIn', { name: space.name })}</p>
                    {assistants.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="menuitem"
                        className="menu-item"
                        onClick={() => {
                          close();
                          navigate(`/settings/assistant/${item.id}/${pageIn('assistant', 'profile')}`);
                        }}
                      >
                        <AssistantMark assistant={item} size="small" />
                        <span className="nav-name grow">{item.name}</span>
                        {item.id === assistant.id && <Check size={16} aria-label={t('settings.currentAssistant')} />}
                      </button>
                    ))}
                  </>
                )}
              </Another>
            )}
          </Group>
        )}
        {space && (
          <Group {...groupProps('space')} mark={<SpaceMark space={space} />} name={space.name}>
            <Pages base={`/settings/space/${space.id}`} pages={SPACE_PAGES} label={space.name} />
            {me.spaces.length > 1 && (
              <Another text={t('settings.anotherSpace')}>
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
                          // The other groups and the way back follow the chosen space.
                          lastSpace.set(item.id);
                          settingsReturn.set(`/s/${item.id}`);
                          navigate(`/settings/space/${item.id}/${pageIn('space', 'details')}`);
                        }}
                      >
                        <SpaceMark space={item} />
                        <span className="nav-name grow">{item.name}</span>
                        {item.id === space.id && <Check size={16} aria-label={t('sidebar.currentSpace')} />}
                      </button>
                    ))}
                  </>
                )}
              </Another>
            )}
          </Group>
        )}
        <Group
          {...groupProps('account')}
          mark={<PersonMark name={me.user.name} photo={me.user.photo} />}
          name={t('settings.groups.account')}
        >
          <Pages base="/settings/account" pages={accountPages(space)} label={t('settings.groups.account')} />
        </Group>
        {me.user.role === 'admin' && (
          <Group
            {...groupProps('server')}
            mark={
              <span className="person-mark" aria-hidden="true">
                <Server size={14} />
              </span>
            }
            name={t('settings.groups.server')}
            alert={formatList([alerts.backups, alerts.updates].filter((each) => each !== undefined))}
          >
            <Pages base="/settings/server" pages={SERVER_PAGES} label={t('settings.groups.server')} alerts={alerts} />
          </Group>
        )}
      </nav>
      <div className="grow" />
      <div className="menu-bar">
        <AccountMenu me={me} />
      </div>
    </>
  );
}
