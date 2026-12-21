import { type PluginToolView, TOOL_RULES, type ToolRule } from '@app/contracts';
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

// A server's tools: each with what it does, whether it says it only reads, and why one is left out. With `onRule`, a
// saved tool that is offered has its rule beside it: Ask first, Allow or Block.
export function ToolList({
  tools,
  onRule,
}: {
  tools: PluginToolView[];
  onRule?: (tool: PluginToolView, rule: ToolRule) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState<{ name: string; text: string } | null>(null);
  if (tools.length === 0) return <p className="supporting">{t('plugins.server.noTools')}</p>;
  return (
    <ul className="list">
      {tools.map((tool) => (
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
            {failed?.name === tool.name && (
              <span className="field-error" role="alert">
                {failed.text}
              </span>
            )}
          </span>
          {onRule && tool.rule && !tool.leftOut && (
            <select
              className="select plugin-rule"
              aria-label={t('plugins.server.ruleLabel', { name: tool.name })}
              value={tool.rule}
              onChange={(event) => {
                setFailed(null);
                onRule(tool, event.target.value as ToolRule).catch((error) =>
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
          )}
        </li>
      ))}
    </ul>
  );
}
