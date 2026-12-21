import { Check, FileText, FolderGit2, Link2, Plus, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router';
import { useAssistants } from '../app/data';
import type { ShellContext } from '../app/shell';
import { ConfirmDialog, MenuButton, RowMenu } from '../components/overlay';
import { Tabs } from '../components/tabs';
import { Button } from '../components/ui';
import { AddressDialog, GitHubDialog, SkillDialog } from './add-own';
import { type CatalogPlugin, catalog } from './catalog';
import { allPlugins, emptyLibrary, type Library, matches, removePlugin, stateOf } from './library';
import { Contents, PluginIcon, PreviewNotice, StateMark, TierBadge, useLibrary } from './parts';

type Adding = 'github' | 'address' | 'skill' | null;

// Plugins: the catalog to browse, what the person installed, and ways to add their own.
export function PluginsPage() {
  const { t } = useTranslation();
  const { me, space } = useOutletContext<ShellContext>();
  const [library, update] = useLibrary(me.user.id);
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState<Adding>(null);
  const navigate = useNavigate();
  if (!space) return null;
  const base = `/s/${space.id}/plugins`;
  const tab = params.get('tab') === 'installed' ? 'installed' : 'browse';
  const count = allPlugins(library).filter((plugin) => library.installed[plugin.id]).length;
  const added = (plugin: CatalogPlugin) => {
    setAdding(null);
    navigate(`${base}/${plugin.id}`);
  };
  return (
    <div className="plugins-page stack-24">
      <div className="row spread">
        <h1>{t('plugins.title')}</h1>
        <MenuButton
          label={t('plugins.add.menu')}
          className="button"
          placement="down"
          trigger={
            <>
              <Plus size={16} aria-hidden="true" />
              {t('plugins.add.menu')}
            </>
          }
        >
          {(close) =>
            (
              [
                ['github', FolderGit2, 'plugins.add.github'],
                ['address', Link2, 'plugins.add.address'],
                ['skill', FileText, 'plugins.add.skill'],
              ] as const
            ).map(([kind, Icon, label]) => (
              <button
                key={kind}
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  close();
                  setAdding(kind);
                }}
              >
                <Icon size={16} aria-hidden="true" />
                {t(label)}
              </button>
            ))
          }
        </MenuButton>
      </div>
      <PreviewNotice />
      <Tabs
        label={t('plugins.title')}
        tabs={[
          { id: 'browse', label: t('plugins.tabs.browse') },
          { id: 'installed', label: t('plugins.tabs.installed', { count }) },
        ]}
        selected={tab}
        onSelect={(id) => setParams(id === 'installed' ? { tab: id } : {}, { replace: true })}
      >
        {tab === 'browse' ? (
          <Browse library={library} base={base} />
        ) : (
          <InstalledList
            library={library}
            base={base}
            spaceId={space.id}
            onBrowse={() => setParams({}, { replace: true })}
            onRemove={(plugin) => update((now) => removePlugin(now, plugin.id))}
          />
        )}
      </Tabs>
      {(count > 0 || Object.keys(library.apps).length > 0) && (
        <div>
          <Button variant="tonal" onClick={() => update(() => emptyLibrary)}>
            {t('plugins.reset')}
          </Button>
        </div>
      )}
      {adding === 'github' && <GitHubDialog update={update} onClose={() => setAdding(null)} onAdded={added} />}
      {adding === 'address' && <AddressDialog update={update} onClose={() => setAdding(null)} onAdded={added} />}
      {adding === 'skill' && (
        <SkillDialog author={me.user.name} update={update} onClose={() => setAdding(null)} onAdded={added} />
      )}
    </div>
  );
}

function Browse({ library, base }: { library: Library; base: string }) {
  const { t } = useTranslation();
  const [words, setWords] = useState('');
  const [category, setCategory] = useState('');
  const id = useId();
  const categories = [...new Set(catalog.plugins.map((plugin) => plugin.category))].sort();
  const found = catalog.plugins.filter((plugin) => matches(plugin, words.trim(), category));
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
                    <Contents plugin={plugin} />
                  </span>
                  {library.installed[plugin.id] && (
                    <span className="status passed plugin-card-installed">
                      <Check size={16} aria-hidden="true" />
                      {t('plugins.installed.mark')}
                    </span>
                  )}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function InstalledList({
  library,
  base,
  spaceId,
  onBrowse,
  onRemove,
}: {
  library: Library;
  base: string;
  spaceId: string;
  onBrowse: () => void;
  onRemove: (plugin: CatalogPlugin) => void;
}) {
  const { t } = useTranslation();
  const assistants = useAssistants(spaceId);
  const [removing, setRemoving] = useState<CatalogPlugin | null>(null);
  const plugins = allPlugins(library).filter((plugin) => library.installed[plugin.id]);
  if (plugins.length === 0)
    return (
      <div className="stack-8">
        <p className="supporting">{t('plugins.installed.none')}</p>
        <div>
          <Button onClick={onBrowse}>{t('plugins.installed.browse')}</Button>
        </div>
      </div>
    );
  return (
    <>
      <ul className="list plugin-list">
        {plugins.map((plugin) => {
          const installed = library.installed[plugin.id];
          const names = (assistants.data ?? [])
            .filter((assistant) => installed?.assistants[assistant.id])
            .map((assistant) => assistant.name);
          const accounts = installed?.accounts.length ?? 0;
          return (
            <li key={plugin.id}>
              <Link className="plugin-row" to={`${base}/${plugin.id}`}>
                <PluginIcon plugin={plugin} />
                <span className="plugin-row-text">
                  <span className="row">
                    <span className="label">
                      <bdi>{plugin.name}</bdi>
                    </span>
                    {plugin.tier === 'own' && <TierBadge tier="own" />}
                  </span>
                  {(accounts > 0 || names.length > 0) && (
                    <span className="supporting">
                      {accounts > 0 && t('plugins.accountCount', { count: accounts })}
                      {accounts > 0 && names.length > 0 && ' · '}
                      {names.length > 0 && (
                        <Trans
                          i18nKey="plugins.installed.usedBy"
                          values={{ names: names.join(t('sidebar.listSeparator')) }}
                          components={{ names: <bdi /> }}
                        />
                      )}
                    </span>
                  )}
                  <StateMark state={stateOf(plugin, installed)} />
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
        <RemoveDialog
          plugin={removing}
          onClose={() => setRemoving(null)}
          onRemove={() => {
            onRemove(removing);
            setRemoving(null);
          }}
        />
      )}
    </>
  );
}

// Names what removing a plugin takes away.
export function RemoveDialog({
  plugin,
  onClose,
  onRemove,
}: {
  plugin: CatalogPlugin;
  onClose: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open
      title={t('plugins.remove.title', { name: plugin.name })}
      body={<p>{t(plugin.tier === 'own' ? 'plugins.remove.ownText' : 'plugins.remove.text')}</p>}
      confirmLabel={t('plugins.remove.action')}
      onConfirm={onRemove}
      onClose={onClose}
    />
  );
}
