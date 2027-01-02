import type { CatalogPlugin, ManagedOverview, PackageServer, PluginView } from '@app/contracts';
import { Check, ChevronDown, GitBranch, Plus, Search, Server, Terminal, Trash2 } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router';
import { errorText } from '../api';
import { useAssistants } from '../app/data';
import type { ShellContext } from '../app/shell';
import { type FilterChip, FilterChips } from '../components/filter-chips';
import { AssistantStack } from '../components/kite';
import { Loading } from '../components/loading';
import { ConfirmDialog, MenuButton, RowMenu } from '../components/overlay';
import { PageHead } from '../components/page-head';
import { LoadProblem } from '../components/page-state';
import { Button, Notice } from '../components/ui';
import { commaList, isolate } from '../i18n/format';
import { AskDialog } from './ask-dialog';
import { isOf, isShown, matches, needsNoAccount, type Show, updateReady, useCatalog } from './catalog';
import { AddEntryDialog } from './catalog-page';
import { useManaged, usePluginActions, usePlugins } from './data';
import { GitHubDialog } from './github-dialog';
import { managedStatus } from './managed';
import { ConnectDialog, connectedTo } from './package-servers';
import { accountNeeds, brokenAccount, PluginIcon, TierBadge, useHolds } from './parts';
import { ProgramDialog } from './program-dialog';
import { ServerDialog } from './server-dialog';
import { SkillDialog } from './skill-dialog';

// Plugins: the person's own plugins and the catalog in one list, and the ways to add one that is not in it.
export function PluginsPage() {
  const { t } = useTranslation();
  const { space } = useOutletContext<ShellContext>();
  const [writing, setWriting] = useState(false);
  const [fromGitHub, setFromGitHub] = useState(false);
  const [byAddress, setByAddress] = useState(false);
  const [program, setProgram] = useState(false);
  // The one server of a package that is nothing else.
  const [named, setNamed] = useState<PackageServer | null>(null);
  const navigate = useNavigate();
  const { search } = useLocation();
  const plugins = usePlugins();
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
        title={t('plugins.title')}
        intro={t('plugins.intro')}
        action={
          <MenuButton
            label={t('plugins.addOwn')}
            className="button"
            placement="down"
            trigger={
              <>
                <Plus size={16} aria-hidden="true" />
                {t('plugins.addOwn')}
                <ChevronDown size={16} aria-hidden="true" />
              </>
            }
          >
            {(close) => (
              <>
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
        }
      />
      <PluginList base={base} spaceId={space.id} onAdd={setAdding} />
      {adding && (
        <AddEntryDialog
          entry={adding}
          onClose={() => setAdding(null)}
          onAdded={(plugin) => navigate(`${base}/${plugin.id}`, { state: { search } })}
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

// One plugin of the list: the whole line opens its page. `note`: what it needs, or who uses it, on a wide page.
function Line({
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
  const { search } = useLocation();
  return (
    <li className="plugin-line">
      <PluginIcon plugin={plugin} />
      <span className="plugin-row-text">
        <Link className="label plugin-line-name" to={to} state={{ search }}>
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

// The person's own plugins and the catalog as one list, with the categories to choose from and a search.
function PluginList({
  base,
  spaceId,
  onAdd,
}: {
  base: string;
  spaceId: string;
  onAdd: (entry: CatalogPlugin) => void;
}) {
  const { t } = useTranslation();
  const holds = useHolds();
  const plugins = usePlugins();
  const managed = useManaged();
  const catalog = useCatalog();
  const assistants = useAssistants(spaceId);
  const [params, setParams] = useSearchParams();
  const [words, setWords] = useState('');
  const [removing, setRemoving] = useState<PluginView | null>(null);
  const [asking, setAsking] = useState(false);
  // The words that were asked for last.
  const [asked, setAsked] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  if (plugins.isPending || managed.isPending || catalog.isPending)
    return <Loading shape="rows" label={t('plugins.catalog.loading')} />;
  if (plugins.isError)
    return (
      <LoadProblem
        error={plugins.error}
        title={t('plugins.loadFailed')}
        busy={plugins.isFetching}
        onRetry={() => void plugins.refetch()}
      />
    );
  const own = plugins.data.filter((plugin) => !plugin.server?.managed);
  const installations = managed.data?.installations ?? [];
  const listed = catalog.data?.plugins;
  const all = (listed ? [...listed, ...(managed.data?.catalog ?? [])] : []).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const ownOf = (entry: (typeof all)[number]) =>
    'image' in entry ? undefined : own.find((plugin) => isOf(plugin, entry));
  const has = (entry: (typeof all)[number]) =>
    'image' in entry ? installations.some((row) => row.plugin === entry.id) : !!ownOf(entry);
  const categories = [...new Set(all.map((entry) => entry.category))].sort();
  const yourCount = own.length + installations.length;
  const chips: FilterChip<Show>[] = [
    { id: '', label: t('plugins.browse.all'), count: yourCount + all.filter((entry) => !has(entry)).length },
    { id: 'yours', label: t('plugins.yours.title'), count: yourCount },
    { id: 'free', label: t('plugins.catalog.needs.none'), count: all.filter(needsNoAccount).length },
    ...categories.map((name) => ({
      id: `in:${name}` as const,
      label: name,
      count: all.filter((entry) => entry.category === name).length,
    })),
  ];
  // Without the catalog there is nothing to choose from: the person's own are all there is.
  const show = (listed && chips.find((chip) => chip.id === params.get('show'))?.id) || '';
  const looked = words.trim();
  const found = all.filter((entry) => isShown(entry, show, has(entry)) && matches(entry, looked));

  const usersOf = (plugin: PluginView | undefined) =>
    (assistants.data ?? []).filter((assistant) => plugin?.assistants.includes(assistant.id));
  const namesOf = (users: ReturnType<typeof usersOf>) =>
    users.length > 0 ? (
      // The faces beside it say the names to a screen reader.
      <span aria-hidden="true">{commaList(users.map((assistant) => assistant.name))}</span>
    ) : (
      assistants.data && t('plugins.yours.unused')
    );
  const yours = [
    ...installations.map((row) => {
      const users = usersOf(plugins.data.find((plugin) => plugin.id === row.id));
      const entry = managed.data?.catalog.find((item) => item.id === row.plugin);
      const name = entry?.name ?? row.plugin;
      return {
        said: entry ?? { name, summary: '', category: '', publisher: '' },
        line: (
          <Line
            key={row.id}
            plugin={entry ?? { id: row.plugin, name }}
            to={`${base}/managed/${row.plugin}`}
            text={t(`plugins.managed.status.${managedStatus(row)}`)}
            mark={
              row.state === 'running' &&
              entry &&
              entry.image !== row.image && <span className="pill">{t('plugins.update.ready')}</span>
            }
            note={namesOf(users)}
          >
            {users.length > 0 && <AssistantStack assistants={users} />}
          </Line>
        ),
      };
    }),
    ...own.map((plugin) => {
      const users = usersOf(plugin);
      const entry = listed?.find((each) => isOf(plugin, each));
      const does = entry?.summary ?? plugin.skills[0]?.description ?? holds.plugin(plugin);
      const broken = plugin.blocked ? undefined : brokenAccount(plugin);
      const state = plugin.blocked
        ? t('plugins.blocked.short')
        : broken
          ? t(accountNeeds(broken))
          : updateReady(plugin, listed) && t('plugins.update.ready');
      return {
        said: {
          name: plugin.name,
          summary: does,
          category: entry?.category ?? '',
          publisher: entry?.publisher ?? '',
        },
        line: (
          <Line
            key={plugin.id}
            plugin={plugin}
            to={`${base}/${plugin.id}`}
            text={does}
            mark={
              state && <span className={`pill ${plugin.blocked ? 'danger' : broken ? 'warning' : ''}`}>{state}</span>
            }
            note={namesOf(users)}
          >
            {users.length > 0 && <AssistantStack assistants={users} />}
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
          </Line>
        ),
      };
    }),
  ];
  const foundYours = show === '' || show === 'yours' ? yours.filter(({ said }) => matches(said, looked)) : [];
  // Also in no other category.
  const missing =
    !!listed &&
    managed.isSuccess &&
    looked.length > 1 &&
    ![...all, ...yours.map(({ said }) => said)].some((plugin) => matches(plugin, looked));
  const count = found.length + foundYours.length;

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
      {listed && (
        <div className="find-box">
          <Search className="find-box-icon" size={18} aria-hidden="true" />
          <input
            ref={search}
            className="input"
            type="search"
            aria-label={t('plugins.browse.search')}
            placeholder={t('plugins.browse.search')}
            value={words}
            onChange={(event) => setWords(event.target.value)}
          />
        </div>
      )}
      <p className="visually-hidden" role="status">
        {missing && asked === looked
          ? t('plugins.ask.sent')
          : looked || show
            ? t('plugins.browse.found', { count })
            : ''}
      </p>
      <div className="plugin-browse">
        <div className={listed ? 'plugin-columns' : undefined}>
          {listed && (
            <FilterChips
              label={t('plugins.browse.category')}
              chips={chips}
              chosen={show}
              onChoose={(id) => {
                setParams(id ? { show: id } : {}, { replace: true });
                // The chips stay in view while the list scrolls: another category starts at its top.
                if ((list.current?.getBoundingClientRect().top ?? 0) < 0) list.current?.scrollIntoView();
              }}
            />
          )}
          <div ref={list} className="stack plugin-found">
            {count > 0 && (
              <div className="card plugin-lines">
                {foundYours.length > 0 && (
                  <section>
                    <h2>{t('plugins.yours.title')}</h2>
                    <ul className="list-plain">{foundYours.map(({ line }) => line)}</ul>
                  </section>
                )}
                {categories.map((name) => {
                  const entries = found.filter((entry) => entry.category === name);
                  return (
                    entries.length > 0 && (
                      <section key={name}>
                        <h2>{name}</h2>
                        <ul className="list-plain">
                          {entries.map((entry) => (
                            <CatalogLine
                              key={entry.id}
                              entry={entry}
                              base={base}
                              own={ownOf(entry)}
                              added={
                                'image' in entry
                                  ? installations.some((row) => row.plugin === entry.id && row.state !== 'retained')
                                  : has(entry)
                              }
                              onAdd={onAdd}
                            />
                          ))}
                        </ul>
                      </section>
                    )
                  );
                })}
              </div>
            )}
            {count === 0 && !looked && (!listed || show === 'yours') && (
              <p className="supporting">{t('plugins.yours.none')}</p>
            )}
            {count === 0 && looked && (
              <p className="supporting">
                {t(missing && asked === looked ? 'plugins.ask.sent' : 'plugins.browse.none')}
              </p>
            )}
            {missing && asked !== looked && (
              <div>
                <Button onClick={() => setAsking(true)}>{t('plugins.ask.title')}</Button>
              </div>
            )}
            {!listed && !catalog.data?.off && (
              <Notice tone={catalog.isError ? 'error' : undefined}>
                <p>{catalog.isError ? errorText(catalog.error) : t('plugins.catalog.missing')}</p>
                <Button busy={catalog.isFetching} onClick={() => void catalog.refetch()}>
                  {t('plugins.catalog.again')}
                </Button>
              </Notice>
            )}
          </div>
        </div>
      </div>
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
      {removing && (
        <RemoveDialog plugin={removing} onClose={() => setRemoving(null)} onRemoved={() => setRemoving(null)} />
      )}
    </>
  );
}

// One plugin of the catalog, with Add. One that runs on the server is installed on its page, so Add opens that.
function CatalogLine({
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
  const { search } = useLocation();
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
        <Link className="button tonal" to={to} state={{ search }} aria-label={label}>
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
