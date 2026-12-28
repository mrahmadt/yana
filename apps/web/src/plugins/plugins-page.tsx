import type { CatalogPlugin, PackageServer, PluginView } from '@app/contracts';
import { ArrowLeft, Blocks, ChevronDown, GitBranch, Plus, Server, Terminal, Trash2 } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router';
import { errorText } from '../api';
import { useAssistants } from '../app/data';
import type { ShellContext } from '../app/shell';
import { AssistantStack } from '../components/kite';
import { ConfirmDialog, MenuButton, RowMenu } from '../components/overlay';
import { PageHead } from '../components/page-head';
import { LoadProblem } from '../components/page-state';
import { Button, Notice } from '../components/ui';
import { commaList } from '../i18n/format';
import { AskDialog } from './ask-dialog';
import { isOf, matches, updateReady, useCatalog } from './catalog';
import { AddEntryDialog } from './catalog-page';
import { useManaged, usePluginActions, usePlugins } from './data';
import { GitHubDialog } from './github-dialog';
import { managedStatus } from './managed';
import { ConnectDialog, connectedTo } from './package-servers';
import { accountNeeds, brokenAccount, PluginIcon, TierBadge, useHolds } from './parts';
import { ProgramDialog } from './program-dialog';
import { ServerDialog } from './server-dialog';
import { SkillDialog } from './skill-dialog';

// Plugins: the person's own plugins, and the catalog to browse.
export function PluginsPage() {
  const { t } = useTranslation();
  const { space } = useOutletContext<ShellContext>();
  const [params] = useSearchParams();
  const [writing, setWriting] = useState(false);
  const [fromGitHub, setFromGitHub] = useState(false);
  const [byAddress, setByAddress] = useState(false);
  const [program, setProgram] = useState(false);
  // The one server of a package that is nothing else.
  const [named, setNamed] = useState<PackageServer | null>(null);
  const navigate = useNavigate();
  const plugins = usePlugins();
  const catalog = useCatalog().data;
  const browsing = params.get('tab') === 'browse' && !catalog?.off;
  // A plugin of the catalog that is being added.
  const [adding, setAdding] = useState<CatalogPlugin | null>(null);
  if (!space) return null;
  const base = `/s/${space.id}/plugins`;
  const ways = [
    { Icon: Plus, label: t('plugins.skill.title'), open: () => setWriting(true) },
    { Icon: GitBranch, label: t('plugins.github.title'), open: () => setFromGitHub(true) },
    { Icon: Server, label: t('plugins.server.title'), open: () => setByAddress(true) },
    { Icon: Terminal, label: t('plugins.program.title'), open: () => setProgram(true) },
  ];
  return (
    <div className="plugins-page stack-24">
      <PageHead
        back={
          browsing && (
            <Link className="icon-button" to={base} aria-label={t('plugins.back')} title={t('plugins.back')}>
              <ArrowLeft size={18} className="flip-rtl" aria-hidden="true" />
            </Link>
          )
        }
        title={t(browsing ? 'plugins.browse.title' : 'plugins.title')}
        intro={t(browsing ? 'plugins.browse.intro' : 'plugins.intro')}
        action={
          !browsing && (
            <MenuButton
              label={t('plugins.add')}
              className="button primary"
              placement="down"
              trigger={
                <>
                  <Plus size={16} aria-hidden="true" />
                  {t('plugins.add')}
                  <ChevronDown size={16} aria-hidden="true" />
                </>
              }
            >
              {(close) => (
                <>
                  {catalog && !catalog.off && (
                    <Link role="menuitem" className="menu-item" to={`${base}?tab=browse`} onClick={close}>
                      <Blocks size={16} aria-hidden="true" />
                      {t('plugins.browse.title')}
                    </Link>
                  )}
                  {ways.map(({ Icon, label, open }) => (
                    <button
                      key={label}
                      type="button"
                      role="menuitem"
                      className="menu-item"
                      onClick={() => {
                        close();
                        open();
                      }}
                    >
                      <Icon size={16} aria-hidden="true" />
                      {label}
                    </button>
                  ))}
                </>
              )}
            </MenuButton>
          )
        }
      />
      {browsing ? (
        <Browse base={base} onAdd={setAdding} />
      ) : (
        <>
          <Yours base={base} spaceId={space.id} />
          <Ready base={base} onAdd={setAdding} />
        </>
      )}
      {adding && (
        <AddEntryDialog
          entry={adding}
          onClose={() => setAdding(null)}
          onAdded={(plugin) => navigate(`${base}/${plugin.id}`)}
        />
      )}
      {writing && (
        <SkillDialog onClose={() => setWriting(false)} onSaved={(plugin) => navigate(`${base}/${plugin.id}`)} />
      )}
      {byAddress && (
        <ServerDialog onClose={() => setByAddress(false)} onAdded={(plugin) => navigate(`${base}/${plugin.id}`)} />
      )}
      {program && (
        <ProgramDialog
          spaceId={space.id}
          onClose={() => setProgram(false)}
          onAdded={(plugin) => navigate(`${base}/${plugin.id}`)}
        />
      )}
      {fromGitHub && (
        <GitHubDialog
          onClose={() => setFromGitHub(false)}
          onAdded={(plugin) => navigate(`${base}/${plugin.id}`)}
          onServer={(server) => {
            // Connected before: its page, not a second connection.
            const connected = connectedTo(server, plugins.data ?? []);
            if (connected) return navigate(`${base}/${connected.id}`);
            setFromGitHub(false);
            setNamed(server);
          }}
        />
      )}
      {named && (
        <ConnectDialog
          server={named}
          spaceId={space.id}
          onClose={() => setNamed(null)}
          onAdded={(plugin) => navigate(`${base}/${plugin.id}`)}
        />
      )}
    </div>
  );
}

// How many plugins of the catalog the first page shows.
const READY = 4;

// A few plugins of the catalog that the person does not have yet, and the way to all of them.
function Ready({ base, onAdd }: { base: string; onAdd: (entry: CatalogPlugin) => void }) {
  const { t } = useTranslation();
  const all = useCatalog().data?.plugins;
  const own = usePlugins().data;
  if (!all || !own) return null;
  const ready = all.filter((entry) => !own.some((each) => isOf(each, entry)));
  // The ones their own makers publish come first.
  const shown = [
    ...ready.filter((each) => each.tier === 'verified'),
    ...ready.filter((each) => each.tier !== 'verified'),
  ];
  if (shown.length === 0) return null;
  return (
    <section className="stack-8">
      <div className="row spread">
        <h2>{t('plugins.ready.title')}</h2>
        <Link to={`${base}?tab=browse`}>{t('plugins.ready.all')}</Link>
      </div>
      <ul className="list-plain plugin-grid">
        {shown.slice(0, READY).map((entry) => (
          <CatalogTile key={entry.id} entry={entry} base={base} brief onAdd={onAdd} />
        ))}
      </ul>
    </section>
  );
}

// One plugin of the catalog: the tile opens its page, and Add starts adding it. `brief` leaves out what it needs.
function CatalogTile({
  entry,
  base,
  brief = false,
  onAdd,
}: {
  entry: CatalogPlugin;
  base: string;
  brief?: boolean;
  onAdd: (entry: CatalogPlugin) => void;
}) {
  const { t } = useTranslation();
  const holds = useHolds();
  const added = usePlugins().data?.some((each) => isOf(each, entry));
  return (
    <li className="card plugin-card">
      <span className="plugin-card-head">
        <PluginIcon plugin={entry} />
        <span className="plugin-card-text">
          <Link className="label plugin-card-name" to={`${base}/${entry.id}`}>
            {entry.name}
          </Link>
          <span className="supporting">{entry.summary}</span>
        </span>
        {added ? (
          <span className="supporting">{t('plugins.catalog.added')}</span>
        ) : (
          <Button
            variant="tonal"
            className="plugin-card-add"
            aria-label={t('plugins.addNamed', { name: entry.name })}
            onClick={() => onAdd(entry)}
          >
            {t('common.add')}
          </Button>
        )}
      </span>
      {(!brief || entry.tier !== 'verified') && (
        <span className="row plugin-card-foot">
          <TierBadge tier={entry.tier} />
          {!brief && (
            <span className="supporting">
              {'server' in entry ? t(`plugins.catalog.needs.${entry.signIn.kind}`) : holds.of(entry.holds)}
            </span>
          )}
        </span>
      )}
    </li>
  );
}

function Browse({ base, onAdd }: { base: string; onAdd: (entry: CatalogPlugin) => void }) {
  const { t } = useTranslation();
  const catalog = useCatalog();
  const managed = useManaged();
  const [words, setWords] = useState('');
  const [category, setCategory] = useState('');
  const [asking, setAsking] = useState(false);
  // The words that were asked for last.
  const [asked, setAsked] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const id = useId();
  if (catalog.isPending)
    return (
      <p className="supporting" role="status">
        {t('plugins.catalog.loading')}
      </p>
    );
  const all = catalog.data?.plugins && [...catalog.data.plugins, ...(managed.data?.catalog ?? [])];
  if (!all)
    return (
      <Notice tone={catalog.isError ? 'error' : undefined}>
        <p>{catalog.isError ? errorText(catalog.error) : t('plugins.catalog.missing')}</p>
        <Button busy={catalog.isFetching} onClick={() => void catalog.refetch()}>
          {t('plugins.catalog.again')}
        </Button>
      </Notice>
    );
  const categories = [...new Set(all.map((plugin) => plugin.category))].sort();
  const looked = words.trim();
  const found = all.filter((plugin) => matches(plugin, looked, category));
  // Also in no other category.
  const missing = managed.isSuccess && looked.length > 1 && !all.some((plugin) => matches(plugin, looked, ''));
  return (
    <div className="stack">
      <div className="plugin-filters">
        <div className="field">
          <label className="label" htmlFor={`${id}-search`}>
            {t('plugins.browse.search')}
          </label>
          <input
            id={`${id}-search`}
            ref={search}
            className="input"
            type="search"
            value={words}
            onChange={(event) => setWords(event.target.value)}
          />
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-category`}>
            {t('plugins.browse.category')}
          </label>
          <select
            id={`${id}-category`}
            className="select"
            value={category}
            onChange={(event) => setCategory(event.target.value)}
          >
            <option value="">{t('plugins.browse.all')}</option>
            {categories.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p className="visually-hidden" role="status">
        {missing && asked === looked
          ? t('plugins.ask.sent')
          : looked || category
            ? t('plugins.browse.found', { count: found.length })
            : ''}
      </p>
      {managed.isError && (
        <LoadProblem
          error={managed.error}
          title={t('plugins.loadFailed')}
          busy={managed.isFetching}
          onRetry={() => void managed.refetch()}
        />
      )}
      {found.length === 0 ? (
        <div className="stack">
          <p className="supporting">{t(missing && asked === looked ? 'plugins.ask.sent' : 'plugins.browse.none')}</p>
          {missing && asked !== looked && (
            <div>
              <Button onClick={() => setAsking(true)}>{t('plugins.ask.title')}</Button>
            </div>
          )}
          {asking && (
            <AskDialog
              words={looked}
              onClose={() => setAsking(false)}
              onSent={() => {
                setAsked(looked);
                setAsking(false);
                // The button that opened the dialog is gone.
                requestAnimationFrame(() => search.current?.focus());
              }}
            />
          )}
        </div>
      ) : (
        <ul className="list-plain plugin-grid">
          {found.map((plugin) =>
            'image' in plugin ? (
              <li key={plugin.id} className="card plugin-card">
                <span className="plugin-card-head">
                  <PluginIcon plugin={plugin} />
                  <span className="plugin-card-text">
                    <Link className="label plugin-card-name" to={`${base}/managed/${plugin.id}`}>
                      {plugin.name}
                    </Link>
                    <span className="supporting">{plugin.summary}</span>
                  </span>
                  <span className="supporting">
                    {t(
                      managed.data?.installations.some((row) => row.plugin === plugin.id && row.state !== 'retained')
                        ? 'plugins.catalog.added'
                        : 'plugins.managed.local',
                    )}
                  </span>
                </span>
                <span className="row plugin-card-foot">
                  <TierBadge tier={plugin.tier} />
                  <bdi className="supporting">{plugin.publisher}</bdi>
                </span>
              </li>
            ) : (
              <CatalogTile key={plugin.id} entry={plugin} base={base} onAdd={onAdd} />
            ),
          )}
        </ul>
      )}
    </div>
  );
}

function Yours({ base, spaceId }: { base: string; spaceId: string }) {
  const { t } = useTranslation();
  const holds = useHolds();
  const plugins = usePlugins();
  const managed = useManaged();
  const assistants = useAssistants(spaceId);
  const catalog = useCatalog().data?.plugins;
  const [removing, setRemoving] = useState<PluginView | null>(null);
  if (plugins.isPending) return null;
  if (plugins.isError)
    return (
      <LoadProblem
        error={plugins.error}
        title={t('plugins.loadFailed')}
        busy={plugins.isFetching}
        onRetry={() => void plugins.refetch()}
      />
    );
  if (!plugins.data.length && !managed.data?.installations.length && !managed.isError)
    return managed.isPending ? null : <p className="supporting">{t('plugins.yours.none')}</p>;
  return (
    <>
      {managed.isError && (
        <LoadProblem
          error={managed.error}
          title={t('plugins.loadFailed')}
          busy={managed.isFetching}
          onRetry={() => void managed.refetch()}
        />
      )}
      {!!(plugins.data.length || managed.data?.installations.length) && (
        <ul className="card list plugin-list">
          {managed.data?.installations.map((row) => {
            const entry = managed.data.catalog.find((item) => item.id === row.plugin);
            const name = entry?.name ?? row.plugin;
            return (
              <li key={row.id}>
                <Link className="plugin-row" to={`${base}/managed/${row.plugin}`}>
                  <PluginIcon plugin={entry ?? { id: row.plugin, name }} />
                  <span className="plugin-row-text">
                    <span className="label">
                      <bdi>{name}</bdi>
                    </span>
                    <span className="supporting">{t(`plugins.managed.status.${managedStatus(row)}`)}</span>
                  </span>
                  {row.state === 'running' && entry && entry.image !== row.image && (
                    <span className="pill">{t('plugins.update.ready')}</span>
                  )}
                </Link>
              </li>
            );
          })}
          {plugins.data.map((plugin) => {
            if (plugin.server?.managed) return null;
            const users = (assistants.data ?? []).filter((assistant) => plugin.assistants.includes(assistant.id));
            const does = catalog?.find((entry) => isOf(plugin, entry))?.summary ?? plugin.skills[0]?.description;
            const broken = plugin.blocked ? undefined : brokenAccount(plugin);
            const state = plugin.blocked
              ? t('plugins.blocked.short')
              : broken
                ? t(accountNeeds(broken))
                : updateReady(plugin, catalog) && t('plugins.update.ready');
            return (
              <li key={plugin.id}>
                <Link className="plugin-row" to={`${base}/${plugin.id}`}>
                  <PluginIcon plugin={plugin} />
                  <span className="plugin-row-text">
                    <span className="label">
                      <bdi>{plugin.name}</bdi>
                    </span>
                    <span className="supporting plugin-does" dir="auto">
                      {does ?? holds.plugin(plugin)}
                    </span>
                    {state && (
                      <span className={`pill ${plugin.blocked ? 'danger' : broken ? 'warning' : ''}`}>{state}</span>
                    )}
                  </span>
                  {users.length > 0 ? (
                    <AssistantStack assistants={users} />
                  ) : (
                    assistants.data && <span className="supporting plugin-unused">{t('plugins.yours.unused')}</span>
                  )}
                </Link>
                <RowMenu
                  label={t('plugins.more', { name: plugin.name })}
                  items={[
                    {
                      label: t('plugins.remove.action'),
                      icon: <Trash2 size={16} aria-hidden="true" />,
                      danger: true,
                      onSelect: () => setRemoving(plugin),
                    },
                  ]}
                />
              </li>
            );
          })}
        </ul>
      )}
      {removing && (
        <RemoveDialog plugin={removing} onClose={() => setRemoving(null)} onRemoved={() => setRemoving(null)} />
      )}
    </>
  );
}

// Deletes a plugin of the person's own, after naming the loss.
export function RemoveDialog({
  plugin,
  onClose,
  onRemoved,
}: {
  plugin: PluginView;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const plugins = usePlugins().data ?? [];
  // The servers it names that are connected: they stay, as other plugins may use them.
  const stay = (plugin.servers ?? []).flatMap((server) => connectedTo(server, plugins)?.name ?? []);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <ConfirmDialog
      open
      busy={busy}
      title={t('plugins.remove.title', { name: plugin.name })}
      body={
        <>
          <p>{t('plugins.remove.text')}</p>
          {plugin.server?.accounts.some((account) => account.signIn) && <p>{t('plugins.accounts.removeSignIn')}</p>}
          {stay.length > 0 && (
            <p>
              <Trans
                i18nKey="plugins.package.stay"
                values={{ names: commaList(stay) }}
                components={{ names: <span /> }}
              />
            </p>
          )}
          {failed && (
            <Notice tone="error">
              <p dir="auto">{failed}</p>
            </Notice>
          )}
        </>
      }
      confirmLabel={t('plugins.remove.action')}
      onConfirm={() => {
        setBusy(true);
        setFailed(null);
        actions.remove(plugin.id).then(onRemoved, (error) => {
          setFailed(errorText(error));
          setBusy(false);
        });
      }}
      onClose={onClose}
    />
  );
}
