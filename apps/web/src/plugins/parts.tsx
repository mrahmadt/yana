import { type CatalogPlugin, type PluginToolView, type PluginView, TOOL_RULES, type ToolRule } from '@app/contracts';
import { BadgeCheck, GitBranch, Pencil, Server, Terminal, Users } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText } from '../api';
import { SpaceMark } from '../app/sidebar';

// A plugin without a picture of its own shows its first letter on a soft colour chosen from its id.
export function PluginIcon({ plugin, small }: { plugin: { id: string; name: string }; small?: boolean }) {
  return <SpaceMark space={{ id: plugin.id, name: plugin.name, photo: null }} large={!small} />;
}

const TIER_ICON = {
  verified: BadgeCheck,
  community: Users,
  own: Pencil,
  github: GitBranch,
  server: Server,
  program: Terminal,
} as const;

// Who stands behind a plugin: the catalog's two kinds, the person who wrote it, or GitHub, unreviewed.
export function TierBadge({ tier }: { tier: CatalogPlugin['tier'] | 'own' | 'github' | 'server' | 'program' }) {
  const { t } = useTranslation();
  const Icon = TIER_ICON[tier];
  return (
    <span className="badge plugin-badge" title={t(`plugins.tierText.${tier}`)}>
      <Icon size={14} aria-hidden="true" />
      {t(`plugins.tier.${tier}`)}
    </span>
  );
}

// What a plugin holds: a server's tools, or "2 skills · 4 servers".
export function useHolds() {
  const { t } = useTranslation();
  const of = ({ skills, servers }: { skills: number; servers: number }) =>
    [
      skills > 0 && t('plugins.skillCount', { count: skills }),
      servers > 0 && t('plugins.serverCount', { count: servers }),
    ]
      .filter(Boolean)
      .join(' · ');
  return {
    of,
    plugin: (plugin: PluginView) =>
      plugin.tools
        ? t('plugins.toolCount', { count: plugin.tools.filter((tool) => !tool.leftOut).length })
        : of({ skills: plugin.skills.length, servers: plugin.servers?.length ?? 0 }),
  };
}

// A server's tools, in a menu since there may be many: the chosen one with what it does, whether it says it only reads,
// and why it is left out. With `onRule`, a saved tool that is offered has its rule on each account beside it: Ask
// first, Allow or Block.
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
  const [chosen, setChosen] = useState('');
  if (tools.length === 0) return <p className="supporting">{t('plugins.server.noTools')}</p>;
  const several = accounts.length > 1;
  const tool = tools.length === 1 ? tools[0] : tools.find((one) => one.name === chosen);
  const ruledOn = (one: PluginToolView) => Boolean(onRule && one.rules && !one.leftOut && accounts.length > 0);
  // A tool in the menu, with its rule when there is one account.
  const option = (one: PluginToolView) => {
    if (one.leftOut) return t('plugins.server.toolLeftOut', { name: one.name });
    const account = !several && ruledOn(one) && accounts[0];
    if (!account) return one.name;
    return t('plugins.server.toolRule', {
      name: one.name,
      rule: t(`plugins.server.rule.${one.rules?.[account.id] ?? 'ask'}`),
    });
  };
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
  const ruled = tool && ruledOn(tool);
  return (
    <div className="stack-8">
      {tools.length > 1 && (
        <select
          className="select"
          aria-label={t('plugins.server.toolLabel')}
          value={tool?.name ?? ''}
          onChange={(event) => setChosen(event.target.value)}
        >
          <option value="">{t('plugins.server.chooseTool', { count: tools.length })}</option>
          {tools.map((one) => (
            <option key={one.name} value={one.name}>
              {option(one)}
            </option>
          ))}
        </select>
      )}
      {tool && (
        <ul className="list">
          <li>
            <span className="stack-4 grow">
              <code className="plugin-tool">{tool.name}</code>
              {tool.description && (
                <span className="supporting" dir="auto">
                  {tool.description}
                </span>
              )}
              {tool.onlyViews && <span className="supporting">{t('plugins.server.onlyViews')}</span>}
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
        </ul>
      )}
    </div>
  );
}
