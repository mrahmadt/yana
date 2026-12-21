import { BadgeCheck, GitBranch, Pencil, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { SpaceMark } from '../app/sidebar';
import type { CatalogPlugin } from './catalog';

// A plugin without a picture of its own shows its first letter on a soft colour chosen from its id.
export function PluginIcon({ plugin, small }: { plugin: { id: string; name: string }; small?: boolean }) {
  return <SpaceMark space={{ id: plugin.id, name: plugin.name, photo: null }} large={!small} />;
}

const TIER_ICON = { verified: BadgeCheck, community: Users, own: Pencil, github: GitBranch } as const;

// Who stands behind a plugin: the catalog's two kinds, the person who wrote it, or GitHub, unreviewed.
export function TierBadge({ tier }: { tier: CatalogPlugin['tier'] | 'own' | 'github' }) {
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
