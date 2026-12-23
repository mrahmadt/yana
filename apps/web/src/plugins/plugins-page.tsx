import type { PackageServer, PluginView } from '@app/contracts';
import { GitBranch, Plus, Server, Terminal, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router';
import { errorText } from '../api';
import { useAssistants } from '../app/data';
import type { ShellContext } from '../app/shell';
import { ConfirmDialog, RowMenu } from '../components/overlay';
import { PageHead } from '../components/page-head';
import { Tabs } from '../components/tabs';
import { Button, Notice } from '../components/ui';
import { isOf, matches, updateReady, useCatalog } from './catalog';
import { usePluginActions, usePlugins } from './data';
import { GitHubDialog } from './github-dialog';
import { ConnectDialog, connectedTo } from './package-servers';
import { PluginIcon, TierBadge, useHolds } from './parts';
import { ProgramDialog } from './program-dialog';
import { ServerDialog } from './server-dialog';
import { SkillDialog } from './skill-dialog';

// Plugins: the person's own plugins, and the catalog to browse.
export function PluginsPage() {
  const { t } = useTranslation();
  const { space } = useOutletContext<ShellContext>();
  const [params, setParams] = useSearchParams();
  const [writing, setWriting] = useState(false);
  const [fromGitHub, setFromGitHub] = useState(false);
  const [byAddress, setByAddress] = useState(false);
  const [program, setProgram] = useState(false);
  // The one server of a package that is nothing else.
  const [named, setNamed] = useState<PackageServer | null>(null);
  const navigate = useNavigate();
  const plugins = usePlugins();
  const noCatalog = useCatalog().data?.off === true;
  if (!space) return null;
  const base = `/s/${space.id}/plugins`;
  const yours = <Yours base={base} spaceId={space.id} onWrite={() => setWriting(true)} />;
  const tab = params.get('tab') === 'browse' ? 'browse' : 'yours';
  return (
    <div className="plugins-page stack-24">
      <PageHead
        title={t('plugins.title')}
        action={
          <div className="row">
            <Button onClick={() => setByAddress(true)}>
              <Server size={16} aria-hidden="true" />
              {t('plugins.server.title')}
            </Button>
            <Button onClick={() => setProgram(true)}>
              <Terminal size={16} aria-hidden="true" />
              {t('plugins.program.title')}
            </Button>
            <Button onClick={() => setFromGitHub(true)}>
              <GitBranch size={16} aria-hidden="true" />
              {t('plugins.github.title')}
            </Button>
            <Button onClick={() => setWriting(true)}>
              <Plus size={16} aria-hidden="true" />
              {t('plugins.skill.title')}
            </Button>
          </div>
        }
      />
      {noCatalog ? (
        yours
      ) : (
        <Tabs
          label={t('plugins.title')}
          tabs={[
            {
              id: 'yours',
              label: plugins.data
                ? t('plugins.tabs.yours', { count: plugins.data.length })
                : t('plugins.tabs.yoursPlain'),
            },
            { id: 'browse', label: t('plugins.tabs.browse') },
          ]}
          selected={tab}
          onSelect={(id) => setParams(id === 'browse' ? { tab: id } : {}, { replace: true })}
        >
          {tab === 'browse' ? <Browse base={base} /> : yours}
        </Tabs>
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

function Browse({ base }: { base: string }) {
  const { t } = useTranslation();
  const catalog = useCatalog();
  const own = usePlugins().data ?? [];
  const holds = useHolds();
  const [words, setWords] = useState('');
  const [category, setCategory] = useState('');
  const id = useId();
  if (catalog.isPending)
    return (
      <p className="supporting" role="status">
        {t('plugins.catalog.loading')}
      </p>
    );
  const all = catalog.data?.plugins;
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
  const found = all.filter((plugin) => matches(plugin, words.trim(), category));
  return (
    <div className="stack">
      <div className="plugin-filters">
        <div className="field">
          <label className="label" htmlFor={`${id}-search`}>
            {t('plugins.browse.search')}
          </label>
          <input
            id={`${id}-search`}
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
        {words.trim() || category ? t('plugins.browse.found', { count: found.length }) : ''}
      </p>
      {found.length === 0 ? (
        <p className="supporting">{t('plugins.browse.none')}</p>
      ) : (
        <ul className="list-plain plugin-grid">
          {found.map((plugin) => (
            <li key={plugin.id}>
              <Link className="card plugin-card" to={`${base}/${plugin.id}`}>
                <span className="plugin-card-head">
                  <PluginIcon plugin={plugin} />
                  <span className="plugin-card-text">
                    <span className="label">{plugin.name}</span>
                    <span className="supporting">{plugin.summary}</span>
                  </span>
                </span>
                <span className="row plugin-card-foot">
                  <TierBadge tier={plugin.tier} />
                  <span className="supporting">
                    {own.some((each) => isOf(each, plugin))
                      ? t('plugins.catalog.added')
                      : 'server' in plugin
                        ? t(`plugins.catalog.needs.${plugin.signIn.kind}`)
                        : holds.of(plugin.holds)}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Yours({ base, spaceId, onWrite }: { base: string; spaceId: string; onWrite: () => void }) {
  const { t } = useTranslation();
  const holds = useHolds();
  const plugins = usePlugins();
  const assistants = useAssistants(spaceId);
  const catalog = useCatalog().data?.plugins;
  const [removing, setRemoving] = useState<PluginView | null>(null);
  if (plugins.isPending) return null;
  if (plugins.isError)
    return (
      <Notice tone="error">
        <p>{errorText(plugins.error)}</p>
      </Notice>
    );
  if (plugins.data.length === 0)
    return (
      <div className="stack-8">
        <p className="supporting">{t('plugins.yours.none')}</p>
        <div>
          <Button onClick={onWrite}>{t('plugins.skill.title')}</Button>
        </div>
      </div>
    );
  return (
    <>
      <ul className="list plugin-list">
        {plugins.data.map((plugin) => {
          const names = (assistants.data ?? [])
            .filter((assistant) => plugin.assistants.includes(assistant.id))
            .map((assistant) => assistant.name);
          return (
            <li key={plugin.id}>
              <Link className="plugin-row" to={`${base}/${plugin.id}`}>
                <PluginIcon plugin={plugin} />
                <span className="plugin-row-text">
                  <span className="label">
                    <bdi>{plugin.name}</bdi>
                  </span>
                  <span className="supporting">
                    {holds.plugin(plugin)}
                    {assistants.data && ' · '}
                    {assistants.data &&
                      (names.length > 0 ? (
                        <Trans
                          i18nKey="plugins.yours.usedBy"
                          values={{ names: names.join(t('sidebar.listSeparator')) }}
                          components={{ names: <bdi /> }}
                        />
                      ) : (
                        t('plugins.yours.unused')
                      ))}
                    {plugin.blocked
                      ? ` · ${t('plugins.blocked.short')}`
                      : updateReady(plugin, catalog) && ` · ${t('plugins.update.ready')}`}
                  </span>
                </span>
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
          {stay.length > 0 && (
            <p>
              <Trans
                i18nKey="plugins.package.stay"
                values={{ names: stay.join(t('sidebar.listSeparator')) }}
                components={{ names: <bdi /> }}
              />
            </p>
          )}
          {failed && (
            <Notice tone="error">
              <p>{failed}</p>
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
