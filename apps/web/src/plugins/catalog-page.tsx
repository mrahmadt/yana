import type { CatalogPlugin, CatalogSignIn, ManagedOverview, PluginCanIcon, PluginView } from '@app/contracts';
import {
  AudioLines,
  BookOpen,
  CalendarDays,
  ChartColumn,
  Clock,
  Code,
  FileText,
  FolderOpen,
  Globe,
  Hand,
  Image,
  Link2,
  ListChecks,
  type LucideIcon,
  Mail,
  MapPin,
  MessageCircle,
  NotebookPen,
  Pencil,
  Search,
  ShieldCheck,
  ShoppingCart,
  Star,
  Table2,
  Users,
  Video,
  Wallet,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { PageHead } from '../components/page-head';
import { Button, Notice } from '../components/ui';
import { OutLink } from '../i18n/links';
import { isOf, isShown, useCatalog } from './catalog';
import { useManaged, usePlugins } from './data';
import { GitHubDialog } from './github-dialog';
import { PluginIcon, TIER_ICON, useHolds, useListState } from './parts';
import { CatalogLine } from './plugin-line';
import { ServerDialog } from './server-dialog';

type ManagedEntry = ManagedOverview['catalog'][number];

const CAN_ICON: Record<PluginCanIcon, LucideIcon> = {
  star: Star,
  search: Search,
  message: MessageCircle,
  mail: Mail,
  calendar: CalendarDays,
  clock: Clock,
  file: FileText,
  folder: FolderOpen,
  note: NotebookPen,
  table: Table2,
  chart: ChartColumn,
  money: Wallet,
  cart: ShoppingCart,
  people: Users,
  code: Code,
  image: Image,
  video: Video,
  sound: AudioLines,
  map: MapPin,
  link: Link2,
  shield: ShieldCheck,
  tasks: ListChecks,
  edit: Pencil,
  book: BookOpen,
  globe: Globe,
};

// One plugin of the catalog, and the button that adds it, or opens it once added.
export function CatalogPage({ entry, back, base }: { entry: CatalogPlugin; back: ReactNode; base: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const list = useListState();
  const plugins = usePlugins();
  const [adding, setAdding] = useState(false);
  const added = plugins.data?.find((plugin) => isOf(plugin, entry));
  const signIn: CatalogSignIn | undefined = 'server' in entry ? entry.signIn : undefined;
  return (
    <>
      <PluginInfo
        entry={entry}
        back={back}
        base={base}
        button={
          added ? (
            <Link className="button" to={`${base}/${added.id}`}>
              {t('plugins.catalog.open')}
            </Link>
          ) : (
            <Button variant="primary" disabled={!plugins.data} onClick={() => setAdding(true)}>
              {t(signIn ? 'plugins.package.connect' : 'plugins.github.add')}
            </Button>
          )
        }
      >
        {added ? (
          <p>{t('plugins.catalog.added')}</p>
        ) : signIn ? (
          <p>{t(`plugins.catalog.how.${signIn.kind}`)}</p>
        ) : (
          'holds' in entry && entry.holds.servers > 0 && <p>{t('plugins.package.later')}</p>
        )}
        {signIn?.kind === 'self' && signIn.untried && <p>{t('plugins.catalog.untried')}</p>}
      </PluginInfo>
      {adding && (
        <AddEntryDialog
          entry={entry}
          onClose={() => setAdding(false)}
          onAdded={(plugin) => navigate(`${base}/${plugin.id}`, { state: list })}
        />
      )}
    </>
  );
}

// The page of a plugin that the person does not have: what it does, and a card with all there is to know before adding
// it. `children`: how it is added, under the button.
export function PluginInfo({
  entry,
  back,
  base,
  button,
  notices,
  children,
}: {
  entry: CatalogPlugin | ManagedEntry;
  back: ReactNode;
  base: string;
  button: ReactNode;
  notices?: ReactNode;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const holds = useHolds();
  const lang = i18n.language === 'ar' || i18n.language === 'es' ? i18n.language : 'en';
  const warning = 'image' in entry ? entry.pairingWarning : undefined;
  const Tier = TIER_ICON[entry.tier];
  const heading = useRef<HTMLHeadingElement>(null);
  // Opened from a list further down, also the one on this page: it starts at its top, for the keyboard too.
  // biome-ignore lint/correctness/useExhaustiveDependencies: for each plugin.
  useEffect(() => {
    document.getElementById('main')?.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [entry.id]);
  return (
    <div className="plugins-page plugin-info">
      <div className="plugin-info-columns">
        <div className="plugin-info-start">
          <PageHead
            heading={heading}
            back={
              <>
                {back}
                <PluginIcon plugin={entry} />
              </>
            }
            title={<bdi>{entry.name}</bdi>}
            intro={
              <>
                <Trans i18nKey="plugins.by" values={{ publisher: entry.publisher }} components={{ name: <bdi /> }} />
                {' · '}
                <bdi>{entry.category}</bdi>
              </>
            }
          />
          <p className="plugin-lead">
            <bdi>{entry.summary}</bdi>
          </p>
          {notices}
          {warning && <Notice tone="warning">{warning.message[lang]}</Notice>}
        </div>
        <div className="card plugin-info-card">
          {button}
          <div className="supporting stack-8">{children}</div>
          <hr />
          <div className="plugin-point">
            <Tier size={18} aria-hidden="true" />
            <div>
              <p className="label">{t(`plugins.tier.${entry.tier}`)}</p>
              <p className="supporting">{t(`plugins.tierText.${entry.tier}`)}</p>
            </div>
          </div>
          {!('holds' in entry && entry.holds.servers === 0) && (
            <div className="plugin-point">
              <Hand size={18} aria-hidden="true" />
              <div>
                <p className="label">{t('plugins.info.approvals')}</p>
                <p className="supporting">{t('plugins.catalog.asks')}</p>
              </div>
            </div>
          )}
          <hr />
          <dl className="plugin-facts">
            <dt>{t('plugins.about.homepage')}</dt>
            <dd>
              <Address href={entry.homepage} />
            </dd>
            {'server' in entry && (
              <>
                <dt>{t('plugins.server.address')}</dt>
                <dd>
                  <code dir="ltr">{entry.server.address}</code>
                </dd>
              </>
            )}
            {'image' in entry && (
              <>
                <dt>{t('plugins.info.version')}</dt>
                <dd>{entry.version}</dd>
              </>
            )}
            {'github' in entry && (
              <>
                <dt>{t('plugins.info.includes')}</dt>
                <dd>{holds.of(entry.holds)}</dd>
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
        </div>
        {entry.can && entry.can.length > 0 && (
          <section className="stack plugin-info-can">
            <h2>{t('plugins.info.can')}</h2>
            <ul className="list-plain plugin-can">
              {entry.can.map(({ icon, title, text }) => {
                const Icon = CAN_ICON[icon];
                return (
                  <li key={title} className="plugin-point">
                    <span className="plugin-can-icon">
                      <Icon size={18} aria-hidden="true" />
                    </span>
                    <div>
                      <p className="label">
                        <bdi>{title}</bdi>
                      </p>
                      <p className="supporting">
                        <bdi>{text}</bdi>
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
      <More entry={entry} base={base} />
    </div>
  );
}

// Three other plugins of the same category that the person does not have.
function More({ entry, base }: { entry: Pick<CatalogPlugin, 'id' | 'category'>; base: string }) {
  const navigate = useNavigate();
  const list = useListState();
  const plugins = usePlugins().data;
  const listed = useCatalog().data?.plugins;
  const managed = useManaged().data;
  const [adding, setAdding] = useState<CatalogPlugin | null>(null);
  if (!plugins || !listed) return null;
  const more = [
    ...listed.filter((other) => !plugins.some((plugin) => isOf(plugin, other))),
    ...(managed?.catalog ?? []).filter((other) => !managed?.installations.some((row) => row.plugin === other.id)),
  ]
    .filter((other) => other.id !== entry.id && isShown(other, `in:${entry.category}`, false))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 3);
  if (more.length === 0) return null;
  return (
    <section className="stack">
      <h2>
        <Trans i18nKey="plugins.info.more" values={{ category: entry.category }} components={{ name: <bdi /> }} />
      </h2>
      <div className="plugin-browse">
        <ul className="card plugin-lines list-plain">
          {more.map((other) => (
            <CatalogLine key={other.id} entry={other} base={base} own={undefined} added={false} onAdd={setAdding} />
          ))}
        </ul>
      </div>
      {adding && (
        <AddEntryDialog
          entry={adding}
          onClose={() => setAdding(null)}
          onAdded={(plugin) => navigate(`${base}/${plugin.id}`, { state: list })}
        />
      )}
    </section>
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
