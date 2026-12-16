import type { AssistantDetail, Me, SpaceView } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Server } from 'lucide-react';
import { NavLink } from 'react-router';
import { api } from '../api';
import { AssistantMark } from '../components/kite';
import { settingsReturn } from './data';
import { AccountMenu, PersonMark, SpaceMark } from './sidebar';

export type SettingsGroup = 'assistant' | 'space' | 'account' | 'server';
type Page = { path: string; label: string };

export const ASSISTANT_PAGES: Page[] = [
  { path: 'profile', label: 'Profile' },
  { path: 'instructions', label: 'Instructions' },
  { path: 'model', label: 'Model and effort' },
  { path: 'memory', label: 'Memory' },
];
export const ACCOUNT_PAGES: Page[] = [
  { path: 'profile', label: 'Profile' },
  { path: 'security', label: 'Sign-in and security' },
  { path: 'about-you', label: 'About you' },
  { path: 'approvals', label: 'Approvals' },
  { path: 'notifications', label: 'Notifications' },
  { path: 'computers', label: 'Computers' },
];
export const SPACE_PAGES: Page[] = [
  { path: 'details', label: 'Space details' },
  { path: 'about-you', label: 'About you' },
  { path: 'vault', label: 'Vault' },
  { path: 'usage', label: 'Usage' },
];
export const SERVER_PAGES: Page[] = [
  { path: 'people', label: 'People' },
  { path: 'details', label: 'Server details' },
  { path: 'ai', label: 'AI and voice' },
  { path: 'memory', label: 'Memory' },
  { path: 'search', label: 'Web search' },
  { path: 'effort', label: 'Assistant effort' },
  { path: 'computers', label: 'Computer settings' },
  { path: 'remote', label: 'Access from anywhere' },
  { path: 'backups', label: 'Backups' },
  { path: 'updates', label: 'Updates' },
  { path: 'usage', label: 'Usage' },
];

export const GROUP_CAPTION: Record<SettingsGroup, string> = {
  assistant: 'Applies to this assistant',
  space: 'Applies in this space',
  account: 'Applies in every space',
  server: 'Applies to everyone',
};

function Pages({ base, pages, label }: { base: string; pages: Page[]; label: string }) {
  return (
    <ul className="list-plain tight" aria-label={label}>
      {pages.map((page) => (
        <li key={page.path}>
          <NavLink to={`${base}/${page.path}`} className="nav-row settings-row">
            {page.label}
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

// One assistant, with what only its settings show.
export function useAssistantDetail(assistantId: string | undefined) {
  return useQuery({
    enabled: Boolean(assistantId),
    queryKey: ['assistant', assistantId],
    queryFn: () => api<AssistantDetail>('GET', `/api/assistants/${assistantId}`),
  });
}

// Settings mode: the settings menu in the side's place, with the way back to the space at the top. `assistantId`: the
// assistant whose settings are open, or whose chat settings were opened from.
export function SettingsNav({ me, space, assistantId }: { me: Me; space: SpaceView | null; assistantId?: string }) {
  const back = settingsReturn.get() ?? (space ? `/s/${space.id}` : '/');
  const assistant = useAssistantDetail(assistantId).data;
  const assistantPages = ASSISTANT_PAGES.filter((page) => page.path !== 'memory' || me.memoryMode !== 'off');
  return (
    <>
      <NavLink to={back} className="nav-row">
        <ArrowLeft size={16} aria-hidden="true" />
        <span className="nav-name">{space ? `Back to ${space.name}` : 'Back'}</span>
      </NavLink>
      <p className="section-title">Settings</p>
      <nav className="stack" aria-label="Settings">
        {assistant && (
          <>
            <section className="stack-8">
              <div className="settings-group-head">
                <AssistantMark key={assistant.id} assistant={assistant} size="small" />
                <div className="tight grow">
                  <span className="label">{assistant.name}</span>
                  <span className="supporting">{GROUP_CAPTION.assistant}</span>
                </div>
              </div>
              <Pages base={`/settings/assistant/${assistant.id}`} pages={assistantPages} label={assistant.name} />
            </section>
            <hr className="nav-rule" />
          </>
        )}
        {space && (
          <section className="stack-8">
            <div className="settings-group-head">
              <SpaceMark space={space} />
              <div className="tight grow">
                <span className="label">{space.name}</span>
                <span className="supporting">{GROUP_CAPTION.space}</span>
              </div>
            </div>
            <Pages base={`/settings/space/${space.id}`} pages={SPACE_PAGES} label={space.name} />
          </section>
        )}
        <hr className="nav-rule" />
        <section className="stack-8">
          <div className="settings-group-head">
            <PersonMark name={me.user.name} photo={me.user.photo} />
            <div className="tight grow">
              <span className="label">Your account</span>
              <span className="supporting">{GROUP_CAPTION.account}</span>
            </div>
          </div>
          <Pages base="/settings/account" pages={ACCOUNT_PAGES} label="Your account" />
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
                  <span className="label">This server</span>
                  <span className="supporting">{GROUP_CAPTION.server}</span>
                </div>
              </div>
              <Pages base="/settings/server" pages={SERVER_PAGES} label="This server" />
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
