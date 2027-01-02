import type { CatalogPlugin, ManagedOverview, PluginView } from '@app/contracts';
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button } from '../components/ui';
import { isolate } from '../i18n/format';
import { PluginIcon, TierBadge, useHolds, useListState } from './parts';

// One plugin of the list: the whole line opens its page. `note`: what it needs, or who uses it, on a wide page.
export function Line({
  plugin,
  to,
  text,
  mark,
  note,
  children,
}: {
  plugin: { id: string; name: string; icon?: string | undefined };
  to: string;
  text?: ReactNode;
  mark?: ReactNode;
  note?: ReactNode;
  children?: ReactNode;
}) {
  const list = useListState();
  return (
    <li className="plugin-line">
      <PluginIcon plugin={plugin} />
      <span className="plugin-row-text">
        <Link className="label plugin-line-name" to={to} state={list}>
          <bdi>{plugin.name}</bdi>
        </Link>
        {text && (
          <span className="supporting plugin-does" dir="auto">
            {text}
          </span>
        )}
        {mark}
      </span>
      <span className="supporting plugin-line-note">{note}</span>
      {children && <span className="plugin-line-end">{children}</span>}
    </li>
  );
}

// One plugin of the catalog, with Add. One that runs on the server is installed on its page, so Add opens that.
export function CatalogLine({
  entry,
  base,
  own,
  added,
  onAdd,
}: {
  entry: CatalogPlugin | ManagedOverview['catalog'][number];
  base: string;
  own: PluginView | undefined;
  added: boolean;
  onAdd: (entry: CatalogPlugin) => void;
}) {
  const { t } = useTranslation();
  const holds = useHolds();
  const managed = 'image' in entry;
  const to = managed ? `${base}/managed/${entry.id}` : `${base}/${own?.id ?? entry.id}`;
  const list = useListState();
  const label = t('plugins.addNamed', { name: isolate(entry.name) });
  return (
    <Line
      plugin={entry}
      to={to}
      text={entry.summary}
      mark={entry.tier === 'community' && <TierBadge tier="community" />}
      note={
        managed
          ? t('plugins.managed.local')
          : 'server' in entry
            ? t(`plugins.catalog.needs.${entry.signIn.kind}`)
            : holds.of(entry.holds)
      }
    >
      {added ? (
        <span className="plugin-added">
          <Check size={16} aria-hidden="true" />
          {t('plugins.catalog.added')}
        </span>
      ) : managed ? (
        <Link className="button tonal" to={to} state={list} aria-label={label}>
          {t('common.add')}
        </Link>
      ) : (
        <Button variant="tonal" aria-label={label} onClick={() => onAdd(entry)}>
          {t('common.add')}
        </Button>
      )}
    </Line>
  );
}
