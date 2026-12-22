import type { AssistantDetail, Me, SpaceView } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import type { ParseKeysWithoutVariables } from 'i18next';
import {
  ArrowLeft,
  AudioLines,
  BadgeCheck,
  Bell,
  Blocks,
  Brain,
  CalendarClock,
  ChartColumn,
  Check,
  ChevronsUpDown,
  CircleUser,
  ClipboardList,
  Cpu,
  DatabaseBackup,
  Gauge,
  Globe,
  Info,
  Laptop,
  type LucideIcon,
  MapPin,
  Monitor,
  NotebookPen,
  RadioTower,
  RefreshCw,
  ScrollText,
  Server,
  ShieldCheck,
  SquareUser,
  Users,
  Vault,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, useLocation, useNavigate, useParams } from 'react-router';
import { api } from '../api';
import { AssistantMark } from '../components/kite';
import { MenuButton } from '../components/overlay';
import { i18n } from '../i18n';
import { lastSpace, settingsReturn, useAssistants } from './data';
import { AccountMenu, PersonMark, SpaceMark } from './sidebar';

export type SettingsGroup = 'assistant' | 'space' | 'account' | 'server';
// `label`: the key of the page's name in en.json.
type Page = { path: string; label: ParseKeysWithoutVariables; icon: LucideIcon };

export const ASSISTANT_PAGES: Page[] = [
  { path: 'profile', label: 'settings.pages.assistant.profile', icon: SquareUser },
  { path: 'instructions', label: 'settings.pages.assistant.instructions', icon: ScrollText },
  { path: 'model', label: 'settings.pages.assistant.model', icon: Cpu },
  { path: 'computer', label: 'settings.pages.assistant.computer', icon: Monitor },
  { path: 'plugins', label: 'settings.pages.assistant.plugins', icon: Blocks },
  { path: 'memory', label: 'settings.pages.assistant.memory', icon: Brain },
  { path: 'open-work', label: 'settings.pages.assistant.openWork', icon: ClipboardList },
  { path: 'routines', label: 'settings.pages.assistant.routines', icon: CalendarClock },
];
export const ACCOUNT_PAGES: Page[] = [
  { path: 'profile', label: 'settings.pages.account.profile', icon: CircleUser },
  { path: 'security', label: 'settings.pages.account.security', icon: ShieldCheck },
  { path: 'about-you', label: 'settings.pages.account.aboutYou', icon: NotebookPen },
  { path: 'places', label: 'settings.pages.account.places', icon: MapPin },
  { path: 'approvals', label: 'settings.pages.account.approvals', icon: BadgeCheck },
  { path: 'notifications', label: 'settings.pages.account.notifications', icon: Bell },
  { path: 'computers', label: 'settings.pages.account.computers', icon: Monitor },
];
export const SPACE_PAGES: Page[] = [
  { path: 'details', label: 'settings.pages.space.details', icon: Info },
  { path: 'about-you', label: 'settings.pages.space.aboutYou', icon: NotebookPen },
  { path: 'vault', label: 'settings.pages.space.vault', icon: Vault },
  { path: 'usage', label: 'settings.pages.space.usage', icon: ChartColumn },
];
export const SERVER_PAGES: Page[] = [
  { path: 'people', label: 'settings.pages.server.people', icon: Users },
  { path: 'details', label: 'settings.pages.server.details', icon: Server },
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
];

// What a group's settings apply to, in the interface's language.
export const groupCaption = (group: SettingsGroup) => i18n.t(`settings.captions.${group}`);

function Pages({ base, pages, label }: { base: string; pages: Page[]; label: string }) {
  const { t } = useTranslation();
  return (
    <ul className="list-plain tight" aria-label={label}>
      {pages.map((page) => (
        <li key={page.path}>
          <NavLink to={`${base}/${page.path}`} className="nav-row settings-row">
            <page.icon className="settings-icon" size={16} aria-hidden="true" />
            {t(page.label)}
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

// A group's head: its mark, name and, when given, a caption. With `menu`, the head is a button that opens a menu to show
// another assistant's or space's settings.
function GroupHead({
  mark,
  name,
  caption,
  menu,
}: {
  mark: ReactNode;
  name: string;
  caption?: string;
  menu?: { label: string; items: (close: () => void) => ReactNode };
}) {
  const head = (
    <>
      {mark}
      <span className="tight grow">
        <span className="label">{name}</span>
        {caption && <span className="supporting">{caption}</span>}
      </span>
    </>
  );
  if (!menu) return <div className="settings-group-head">{head}</div>;
  return (
    <MenuButton
      label={menu.label}
      className="settings-group-head settings-switch"
      placement="down"
      trigger={
        <>
          {head}
          <ChevronsUpDown className="settings-icon" size={16} aria-hidden="true" />
        </>
      }
    >
      {menu.items}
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
  const assistantPages = ASSISTANT_PAGES.filter((page) => page.path !== 'memory' || me.memoryMode !== 'off');
  return (
    <>
      <NavLink to={back} className="nav-row">
        <ArrowLeft size={16} aria-hidden="true" />
        <span className="nav-name">{space ? t('settings.backTo', { name: space.name }) : t('settings.back')}</span>
      </NavLink>
      <p className="section-title">{t('settings.title')}</p>
      <nav className="stack" aria-label={t('settings.title')}>
        {assistant && (
          <>
            <section className="stack-8">
              <GroupHead
                mark={<AssistantMark key={assistant.id} assistant={assistant} size="small" />}
                name={assistant.name}
                menu={
                  space && assistants && assistants.length > 1
                    ? {
                        label: t('settings.switchAssistant', { name: assistant.name }),
                        items: (close) => (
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
                                {item.id === assistant.id && (
                                  <Check size={16} aria-label={t('settings.currentAssistant')} />
                                )}
                              </button>
                            ))}
                          </>
                        ),
                      }
                    : undefined
                }
              />
              <Pages base={`/settings/assistant/${assistant.id}`} pages={assistantPages} label={assistant.name} />
            </section>
            <hr className="nav-rule" />
          </>
        )}
        {space && (
          <section className="stack-8">
            <GroupHead
              mark={<SpaceMark space={space} />}
              name={space.name}
              caption={groupCaption('space')}
              menu={
                me.spaces.length > 1
                  ? {
                      label: t('sidebar.switchSpace', { name: space.name }),
                      items: (close) => (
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
                      ),
                    }
                  : undefined
              }
            />
            <Pages base={`/settings/space/${space.id}`} pages={SPACE_PAGES} label={space.name} />
          </section>
        )}
        <hr className="nav-rule" />
        <section className="stack-8">
          <div className="settings-group-head">
            <PersonMark name={me.user.name} photo={me.user.photo} />
            <div className="tight grow">
              <span className="label">{t('settings.groups.account')}</span>
              <span className="supporting">{groupCaption('account')}</span>
            </div>
          </div>
          <Pages base="/settings/account" pages={ACCOUNT_PAGES} label={t('settings.groups.account')} />
        </section>
        {me.user.role === 'admin' && (
          <>
            <hr className="nav-rule" />
            <section className="stack-8">
              <div className="settings-group-head">
                <span className="person-mark" aria-hidden="true">
                  <Server size={14} />
                </span>
                <div className="tight grow">
                  <span className="label">{t('settings.groups.server')}</span>
                  <span className="supporting">{groupCaption('server')}</span>
                </div>
              </div>
              <Pages base="/settings/server" pages={SERVER_PAGES} label={t('settings.groups.server')} />
            </section>
          </>
        )}
      </nav>
      <div className="grow" />
      <hr className="nav-rule" />
      <AccountMenu me={me} />
    </>
  );
}
