import { BadgeCheck, CircleAlert, CircleCheck, CircleDashed, KeyRound, ShieldQuestion, Users } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SpaceMark } from '../app/sidebar';
import { Notice } from '../components/ui';
import type { CatalogPlugin } from './catalog';
import { type Installed, type Library, load, type PluginState, save, setAccountUse } from './library';

// The person's library, kept in the browser. `update` saves each change.
export function useLibrary(userId: string) {
  const [library, setLibrary] = useState(() => load(userId));
  const current = useRef(library);
  const update = (edit: (library: Library) => Library) => {
    current.current = edit(current.current);
    save(userId, current.current);
    setLibrary(current.current);
  };
  return [library, update] as const;
}

export type Update = ReturnType<typeof useLibrary>[1];

// Says on every plugin screen that the plugins are samples.
export function PreviewNotice() {
  const { t } = useTranslation();
  return (
    <Notice>
      <p>{t('plugins.preview')}</p>
    </Notice>
  );
}

// A plugin without a picture of its own shows its first letter on a soft colour chosen from its id.
export function PluginIcon({ plugin, small }: { plugin: CatalogPlugin; small?: boolean }) {
  return <SpaceMark space={{ id: plugin.id, name: plugin.name, photo: null }} large={!small} />;
}

const TIER_ICON = { verified: BadgeCheck, community: Users, own: ShieldQuestion } as const;

export function TierBadge({ tier }: { tier: CatalogPlugin['tier'] }) {
  const { t } = useTranslation();
  const Icon = TIER_ICON[tier];
  return (
    <span className="badge plugin-badge" title={t(`plugins.tierText.${tier}`)}>
      <Icon size={14} aria-hidden="true" />
      {t(`plugins.tier.${tier}`)}
    </span>
  );
}

// "2 skills · 14 tools"
export function Contents({ plugin }: { plugin: CatalogPlugin }) {
  const { t } = useTranslation();
  const tools = plugin.servers.reduce((sum, server) => sum + server.tools.length, 0);
  const parts = [
    plugin.skills.length > 0 && t('plugins.skillCount', { count: plugin.skills.length }),
    tools > 0 && t('plugins.toolCount', { count: tools }),
  ].filter(Boolean);
  return <>{parts.join(' · ')}</>;
}

const STATE = {
  ready: { tone: 'passed', icon: CircleCheck },
  'needs-sign-in': { tone: 'warning', icon: KeyRound },
  problem: { tone: 'failed', icon: CircleAlert },
  unused: { tone: 'muted', icon: CircleDashed },
} as const;

export function StateMark({ state }: { state: PluginState }) {
  const { t } = useTranslation();
  const { tone, icon: Icon } = STATE[state];
  return (
    <span className={`status ${tone}`}>
      <Icon size={16} aria-hidden="true" />
      {t(`plugins.state.${state}`)}
    </span>
  );
}

// Which accounts of a plugin one assistant may use. Shown when there is a choice to make: more than one account, or
// an account the assistant does not have.
export function AccountUses({
  plugin,
  installed,
  assistantId,
  legend,
  update,
}: {
  plugin: CatalogPlugin;
  installed: Installed;
  assistantId: string;
  legend: string;
  update: Update;
}) {
  const uses = installed.assistants[assistantId];
  if (!uses) return null;
  if (installed.accounts.length < 2 && uses.length === installed.accounts.length) return null;
  const manyServers = plugin.servers.length > 1;
  return (
    <fieldset className="plain-fieldset stack-8 plugin-uses">
      <legend className="supporting">{legend}</legend>
      {installed.accounts.map((account) => (
        <label key={account.id} className="check">
          <input
            type="checkbox"
            checked={uses.includes(account.id)}
            onChange={(event) =>
              update((library) => setAccountUse(library, plugin.id, assistantId, account.id, event.target.checked))
            }
          />
          <span>
            <bdi>{account.label}</bdi>
            {manyServers && (
              <span className="supporting">
                {' · '}
                {plugin.servers.find((server) => server.id === account.server)?.name}
              </span>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
