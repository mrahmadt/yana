import type { CatalogPlugin, PluginView } from '@app/contracts';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { PageHead } from '../components/page-head';
import { Button } from '../components/ui';
import { OutLink } from '../i18n/links';
import { isOf } from './catalog';
import { usePlugins } from './data';
import { GitHubDialog } from './github-dialog';
import { PluginIcon, TierBadge, useHolds } from './parts';
import { ServerDialog } from './server-dialog';

// One plugin of the catalog: what it is, how it connects, and the button that adds it, or opens it once added.
export function CatalogPage({ entry, back, base }: { entry: CatalogPlugin; back: React.ReactNode; base: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const plugins = usePlugins();
  const holds = useHolds();
  const [adding, setAdding] = useState(false);
  const added = plugins.data?.find((plugin) => isOf(plugin, entry));
  const open = (plugin: { id: string }) => navigate(`${base}/${plugin.id}`);
  return (
    <div className="page stack-24">
      <PageHead
        back={
          <>
            {back}
            <PluginIcon plugin={entry} />
          </>
        }
        title={<bdi>{entry.name}</bdi>}
        intro={
          <span className="row">
            <Trans i18nKey="plugins.by" values={{ publisher: entry.publisher }} components={{ name: <bdi /> }} />
            <TierBadge tier={entry.tier} />
          </span>
        }
        action={
          added ? (
            <Link className="button" to={`${base}/${added.id}`}>
              {t('plugins.catalog.open')}
            </Link>
          ) : (
            <Button variant="primary" disabled={!plugins.data} onClick={() => setAdding(true)}>
              {t('server' in entry ? 'plugins.package.connect' : 'plugins.github.add')}
            </Button>
          )
        }
      />
      <div className="stack-8">
        <p dir="auto">{entry.summary}</p>
        <p className="supporting">
          {'server' in entry ? t(`plugins.catalog.how.${entry.signIn.kind}`) : holds.of(entry.holds)}
        </p>
        {'server' in entry && entry.signIn.kind === 'self' && entry.signIn.untried && (
          <p className="supporting">{t('plugins.catalog.untried')}</p>
        )}
      </div>
      {added && <p className="supporting">{t('plugins.catalog.added')}</p>}
      <section className="stack-8">
        <h2>{t('plugins.about.title')}</h2>
        <dl className="plugin-facts">
          <dt>{t('plugins.about.homepage')}</dt>
          <dd>
            <Address href={entry.homepage} />
          </dd>
          {'server' in entry ? (
            <>
              <dt>{t('plugins.server.address')}</dt>
              <dd>
                <code dir="ltr">{entry.server.address}</code>
              </dd>
            </>
          ) : (
            <>
              <dt>{t('plugins.about.source')}</dt>
              <dd>
                <Address href={entry.github.address} />
              </dd>
              <dt>{t('plugins.about.commit')}</dt>
              <dd>
                <code>{entry.github.commit.slice(0, 7)}</code>
              </dd>
              {entry.license && (
                <>
                  <dt>{t('plugins.about.license')}</dt>
                  <dd>{entry.license}</dd>
                </>
              )}
            </>
          )}
        </dl>
      </section>
      {adding && <AddEntryDialog entry={entry} onClose={() => setAdding(false)} onAdded={open} />}
    </div>
  );
}

// Adds a plugin of the catalog: a server is connected, a package is shown before it is added.
export function AddEntryDialog({
  entry,
  onClose,
  onAdded,
}: {
  entry: CatalogPlugin;
  onClose: () => void;
  onAdded: (plugin: PluginView) => void;
}) {
  return 'server' in entry ? (
    <ServerDialog
      named={{ name: entry.name, address: entry.server.address }}
      how={entry.signIn}
      onClose={onClose}
      onAdded={onAdded}
    />
  ) : (
    <GitHubDialog start={{ ...entry.github, name: entry.name }} onClose={onClose} onAdded={onAdded} />
  );
}

function Address({ href }: { href: string }) {
  return (
    <OutLink href={href}>
      <Trans
        i18nKey="plugins.about.sourceLink"
        values={{ address: href.replace(/^https:\/\//, '') }}
        components={{ address: <bdi /> }}
      />
    </OutLink>
  );
}
