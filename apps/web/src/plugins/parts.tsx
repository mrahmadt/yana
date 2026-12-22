import { type PluginToolView, type PluginView, TOOL_RULES, type ToolRule } from '@app/contracts';
import { BadgeCheck, GitBranch, Pencil, Server, Users } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText } from '../api';
import { SpaceMark } from '../app/sidebar';
import type { CatalogPlugin } from './catalog';

// A plugin without a picture of its own shows its first letter on a soft colour chosen from its id.
export function PluginIcon({ plugin, small }: { plugin: { id: string; name: string }; small?: boolean }) {
  return <SpaceMark space={{ id: plugin.id, name: plugin.name, photo: null }} large={!small} />;
}

const TIER_ICON = { verified: BadgeCheck, community: Users, own: Pencil, github: GitBranch, server: Server } as const;

// Who stands behind a plugin: the catalog's two kinds, the person who wrote it, or GitHub, unreviewed.
export function TierBadge({ tier }: { tier: CatalogPlugin['tier'] | 'own' | 'github' | 'server' }) {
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

// What one of the person's plugins holds: a server's tools, or "2 skills · 4 servers".
export function useHolds() {
  const { t } = useTranslation();
  return (plugin: PluginView) =>
    plugin.tools
      ? t('plugins.toolCount', { count: plugin.tools.filter((tool) => !tool.leftOut).length })
      : [
          plugin.skills.length > 0 && t('plugins.skillCount', { count: plugin.skills.length }),
          plugin.servers && t('plugins.serverCount', { count: plugin.servers.length }),
        ]
          .filter(Boolean)
          .join(' · ');
}

// A server's tools: each with what it does, whether it says it only reads, and why one is left out. With `onRule`, a
// saved tool that is offered has its rule on each account beside it: Ask first, Allow or Block.
export function ToolList({
  tools,
  accounts = [],
  onRule,
}: {
  tools: PluginToolView[];
  accounts?: { id: string; label: string }[];
  onRule?: (tool: PluginToolView, accountId: string, rule: ToolRule) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState<{ name: string; text: string } | null>(null);
  if (tools.length === 0) return <p className="supporting">{t('plugins.server.noTools')}</p>;
  const several = accounts.length > 1;
  const select = (tool: PluginToolView, account: { id: string; label: string }) => (
    <select
      className="select plugin-rule"
      aria-label={
        several
          ? t('plugins.server.ruleOnLabel', { name: tool.name, account: account.label })
          : t('plugins.server.ruleLabel', { name: tool.name })
      }
      value={tool.rules?.[account.id] ?? 'ask'}
      onChange={(event) => {
        setFailed(null);
        onRule?.(tool, account.id, event.target.value as ToolRule).catch((error) =>
          setFailed({ name: tool.name, text: errorText(error) }),
        );
      }}
    >
      {TOOL_RULES.map((rule) => (
        <option key={rule} value={rule}>
          {t(`plugins.server.rule.${rule}`)}
        </option>
      ))}
    </select>
  );
  return (
    <ul className="list">
      {tools.map((tool) => {
        const ruled = Boolean(onRule && tool.rules && !tool.leftOut && accounts.length > 0);
        return (
          <li key={tool.name}>
            <span className="stack-4 grow">
              <code className="plugin-tool">{tool.name}</code>
              {tool.description && (
                <span className="supporting" dir="auto">
                  {tool.description}
                </span>
              )}
              {tool.readOnly && <span className="supporting">{t('plugins.server.readOnly')}</span>}
              {tool.leftOut && (
                <span className="supporting">
                  {t('plugins.server.leftOut')} <span dir="auto">{tool.leftOut}</span>
                </span>
              )}
              {ruled && several && (
                <span className="plugin-rules">
                  {accounts.map((account) => (
                    <span key={account.id} className="plugin-rule-account">
                      <span className="supporting" dir="auto">
                        {account.label}
                      </span>
                      {select(tool, account)}
                    </span>
                  ))}
                </span>
              )}
              {failed?.name === tool.name && (
                <span className="field-error" role="alert">
                  {failed.text}
                </span>
              )}
            </span>
            {ruled && !several && accounts[0] && select(tool, accounts[0])}
          </li>
        );
      })}
    </ul>
  );
}
