import { type PluginView, SERVER_TOOLS_FOUND_MAX, SERVER_TOOLS_PER_REPLY, type ServerCheck } from '@app/contracts';
import { ArrowLeft, Pencil } from 'lucide-react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router';
import { errorText } from '../api';
import { useAssistants } from '../app/data';
import type { ShellContext } from '../app/shell';
import { Disclosure } from '../components/overlay';
import { Button, Notice, Switch } from '../components/ui';
import { formatDate } from '../i18n/format';
import { OutLink } from '../i18n/links';
import { Accounts } from './accounts';
import { isSame, useCatalog } from './catalog';
import { CatalogPage } from './catalog-page';
import { usePluginActions, usePlugins } from './data';
import { PackageServers } from './package-servers';
import { PackageUpdate } from './package-update';
import { PluginIcon, TierBadge, ToolList } from './parts';
import { RemoveDialog } from './plugins-page';
import { ProgramLink } from './program-dialog';
import { SkillDialog } from './skill-dialog';

// One plugin: one of the catalog, to add it, or one of the person's own, which they change and give to assistants.
export function PluginPage() {
  const { t } = useTranslation();
  const { pluginId } = useParams();
  const { space } = useOutletContext<ShellContext>();
  const plugins = usePlugins();
  const catalog = useCatalog();
  if (!space) return null;
  const base = `/s/${space.id}/plugins`;
  const back = (
    <div>
      <Link className="icon-button" to={base} aria-label={t('plugins.back')} title={t('plugins.back')}>
        <ArrowLeft size={18} className="flip-rtl" aria-hidden="true" />
      </Link>
    </div>
  );
  if (plugins.isPending) return null;
  const own = plugins.data?.find((item) => item.id === pluginId);
  const entry = catalog.data?.plugins?.find((item) => item.id === pluginId);
  if (!own && entry) return <CatalogPage entry={entry} back={back} base={base} />;
  // Removed here a moment ago: the page is leaving.
  if (!own && (plugins.isFetching || catalog.isPending)) return null;
  if (!own)
    return (
      <div className="page stack">
        {back}
        <Notice tone="error">
          <p>{plugins.isError ? errorText(plugins.error) : t('plugins.notFound')}</p>
        </Notice>
      </div>
    );
  return <OwnPage plugin={own} back={back} base={base} spaceId={space.id} spaceName={space.name} />;
}

function OwnPage({
  plugin,
  back,
  base,
  spaceId,
  spaceName,
}: {
  plugin: PluginView;
  back: React.ReactNode;
  base: string;
  spaceId: string;
  spaceName: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const entry = useCatalog().data?.plugins?.find((each) => isSame(plugin, each));
  // Changing is for a plugin of one skill, as New skill makes them.
  const editable = plugin.kind === 'own' && plugin.skills.length === 1;
  return (
    <div className="page stack-24">
      {back}
      <div className="plugin-head">
        <PluginIcon plugin={plugin} />
        <div className="stack-8">
          <h1>
            <bdi>{plugin.name}</bdi>
          </h1>
          <div className="row">
            <TierBadge tier={entry?.tier ?? (plugin.server?.program ? 'program' : plugin.kind)} />
          </div>
        </div>
      </div>
      {plugin.blocked && (
        <Notice tone="error">
          <p>{t('plugins.blocked.text')}</p>
          <p dir="auto">{plugin.blocked}</p>
        </Notice>
      )}
      <div className="row">
        {editable && (
          <Button onClick={() => setEditing(true)}>
            <Pencil size={16} aria-hidden="true" />
            {t('plugins.skill.edit')}
          </Button>
        )}
        <Button variant="danger-outline" onClick={() => setRemoving(true)}>
          {t('plugins.remove.action')}
        </Button>
      </div>
      {plugin.kind === 'github' && !plugin.blocked && <PackageUpdate key={plugin.id} plugin={plugin} />}
      <Assistants plugin={plugin} spaceId={spaceId} spaceName={spaceName} />
      {plugin.servers && <PackageServers plugin={plugin} base={base} spaceId={spaceId} />}
      {plugin.skills.length > 0 && (
        <section className="stack">
          <h2>{t(plugin.servers ? 'plugins.package.skills' : 'plugins.includes.title')}</h2>
          <ul className="list">
            {plugin.skills.map((skill) => (
              <li key={skill.id}>
                <span className="stack-4 grow">
                  <code className="plugin-tool">{skill.name}</code>
                  <span className="supporting" dir="auto">
                    {skill.description}
                  </span>
                  <Disclosure label={t('plugins.includes.instructions')}>
                    <p className="plugin-instructions" dir="auto">
                      {skill.instructions}
                    </p>
                  </Disclosure>
                  {skill.files.length > 0 && (
                    <Disclosure label={t('plugins.includes.files', { count: skill.files.length })}>
                      <ul className="stack-4">
                        {skill.files.map((file) => (
                          <li key={file}>
                            <code className="plugin-tool">{file}</code>
                          </li>
                        ))}
                      </ul>
                    </Disclosure>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {plugin.kind === 'github' && <GitHubAbout plugin={plugin} />}
      {plugin.server && <ServerAbout plugin={plugin} />}
      {editing && <SkillDialog plugin={plugin} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} />}
      {removing && <RemoveDialog plugin={plugin} onClose={() => setRemoving(false)} onRemoved={() => navigate(base)} />}
    </div>
  );
}

// Which assistants of this space use the plugin. A switch that the server refuses says why under it.
export function Assistants({ plugin, spaceId, spaceName }: { plugin: PluginView; spaceId: string; spaceName: string }) {
  const { t } = useTranslation();
  const assistants = useAssistants(spaceId);
  return (
    <section className="stack">
      <div className="stack-8">
        <h2>{t('plugins.assistants.title')}</h2>
        <p className="supporting">{t('plugins.assistants.text', { space: spaceName })}</p>
      </div>
      {assistants.isError && (
        <Notice tone="error">
          <p>{errorText(assistants.error)}</p>
        </Notice>
      )}
      <div className="stack-8">
        {assistants.data?.map((assistant) => (
          <UseSwitch
            key={assistant.id}
            plugin={plugin}
            assistantId={assistant.id}
            label={assistant.name}
            description={
              plugin.server?.program && !assistant.computerOn ? t('plugins.program.needsComputer') : undefined
            }
          />
        ))}
      </div>
    </section>
  );
}

// One assistant's use of one plugin, saved when switched.
export function UseSwitch({
  plugin,
  assistantId,
  label,
  description,
}: {
  plugin: PluginView;
  assistantId: string;
  label: string;
  description?: string;
}) {
  const actions = usePluginActions();
  // The position asked for, shown until the server has answered and the list is read again.
  const [asked, setAsked] = useState<boolean | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <div className="stack-8">
      <Switch
        label={label}
        description={description}
        checked={asked ?? plugin.assistants.includes(assistantId)}
        busy={asked !== null}
        onChange={async (on) => {
          setAsked(on);
          setFailed(null);
          try {
            await actions.assign(plugin.id, assistantId, on);
          } catch (error) {
            setFailed(errorText(error));
          } finally {
            setAsked(null);
          }
        }}
      />
      {failed && (
        <p className="field-error" role="alert">
          {failed}
        </p>
      )}
    </div>
  );
}

// Where a plugin from GitHub came from, and the commit it is pinned at.
function GitHubAbout({ plugin }: { plugin: PluginView }) {
  const { t } = useTranslation();
  return (
    <section className="stack-8">
      <h2>{t('plugins.about.title')}</h2>
      <dl className="plugin-facts">
        <dt>{t('plugins.about.source')}</dt>
        <dd>
          <OutLink href={plugin.source}>
            <Trans
              i18nKey="plugins.about.sourceLink"
              values={{ address: plugin.source.replace(/^https:\/\//, '') }}
              components={{ address: <bdi /> }}
            />
          </OutLink>
        </dd>
        {plugin.commit && (
          <>
            <dt>{t('plugins.about.commit')}</dt>
            <dd>
              <code>{plugin.commit.slice(0, 7)}</code>
            </dd>
          </>
        )}
        <dt>{t('plugins.about.added')}</dt>
        <dd>{formatDate(plugin.createdAt, { dateStyle: 'medium' })}</dd>
      </dl>
    </section>
  );
}

// A server: its tools with their rules, its changes, the last error a call met, its address and whether it is sent a
// key.
function ServerAbout({ plugin }: { plugin: PluginView }) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const server = plugin.server;
  if (!server) return null;
  return (
    <>
      <section className="stack">
        <h2>{t('plugins.server.tools')}</h2>
        <p className="supporting">
          {t('plugins.server.rules', { count: SERVER_TOOLS_PER_REPLY, max: SERVER_TOOLS_FOUND_MAX })}
        </p>
        <ToolList
          tools={plugin.tools ?? []}
          accounts={server.accounts}
          onRule={async (tool, accountId, rule) => {
            if (tool.id) await actions.setRule(plugin.id, tool.id, accountId, rule);
          }}
        />
      </section>
      <Accounts plugin={plugin} />
      {!plugin.blocked && <CheckAgain plugin={plugin} />}
      {server.lastError && (
        <Notice tone="warning">
          <p dir="auto">
            {t('plugins.server.lastError', {
              when: formatDate(server.lastErrorAt ?? plugin.updatedAt, { dateStyle: 'medium', timeStyle: 'short' }),
            })}{' '}
            {server.lastError}
          </p>
        </Notice>
      )}
      <section className="stack-8">
        <h2>{t('plugins.about.title')}</h2>
        <dl className="plugin-facts">
          {server.program ? (
            <>
              <dt>{t('plugins.program.package')}</dt>
              <dd>
                <ProgramLink name={server.program.package} page={server.address} />
              </dd>
              <dt>{t('plugins.program.version')}</dt>
              <dd>
                <code>{server.program.version}</code>
              </dd>
              {server.program.args.length > 0 && (
                <>
                  <dt>{t('plugins.program.args')}</dt>
                  <dd>
                    <code dir="ltr">{server.program.args.join(' ')}</code>
                  </dd>
                </>
              )}
            </>
          ) : (
            <>
              <dt>{t('plugins.server.address')}</dt>
              <dd>
                <code dir="ltr">{server.address}</code>
              </dd>
            </>
          )}
          <dt>{t('plugins.about.added')}</dt>
          <dd>{formatDate(plugin.createdAt, { dateStyle: 'medium' })}</dd>
        </dl>
      </section>
    </>
  );
}

// Reads the server again (or looks for another version of a program) and lists what changed since its tools were saved; Accept saves them as the check showed
// them, and new and changed tools ask first again.
function CheckAgain({ plugin }: { plugin: PluginView }) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const [check, setCheck] = useState<ServerCheck | null>(null);
  const [busy, setBusy] = useState<'check' | 'accept' | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const program = plugin.server?.program;
  const changed = Boolean(check && (check.version || check.changes.length > 0));
  const run = async (what: 'check' | 'accept') => {
    setBusy(what);
    setFailed(null);
    try {
      if (what === 'check') setCheck(await actions.checkServer(plugin.id));
      else if (check) {
        await actions.acceptServer(plugin.id, check.seen);
        setCheck(null);
      }
    } catch (error) {
      setFailed(errorText(error));
      if (what === 'accept') setCheck(null);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="stack" aria-live="polite">
      <h2>{t(program ? 'plugins.update.title' : 'plugins.server.checkTitle')}</h2>
      <p className="supporting">
        {program ? t('plugins.program.checkText', { version: program.version }) : t('plugins.server.checkText')}
      </p>
      {check?.version && <p>{t('plugins.program.newVersion', { version: check.version })}</p>}
      {check && !changed && <p>{t(program ? 'plugins.program.noChanges' : 'plugins.server.noChanges')}</p>}
      {check && check.changes.length > 0 && (
        <ul className="list">
          {check.changes.map((change) => (
            <li key={change.name}>
              <span className="stack-4 grow">
                <span>
                  <code className="plugin-tool">{change.name}</code>{' '}
                  <span className="supporting">{t(`plugins.server.change.${change.change}`)}</span>
                </span>
                {change.description && change.change !== 'gone' && (
                  <span className="supporting" dir="auto">
                    {change.description}
                  </span>
                )}
                {change.leftOut && (
                  <span className="supporting">
                    {t('plugins.server.leftOut')} <span dir="auto">{change.leftOut}</span>
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {failed && (
        <Notice tone="error">
          <p>{failed}</p>
        </Notice>
      )}
      <div className="row">
        {changed ? (
          <Button
            variant="primary"
            busy={busy === 'accept'}
            disabled={busy !== null}
            onClick={() => void run('accept')}
          >
            {t(check?.version ? 'plugins.update.action' : 'plugins.server.accept')}
          </Button>
        ) : (
          <Button busy={busy === 'check'} disabled={busy !== null} onClick={() => void run('check')}>
            {t(program ? 'plugins.update.check' : 'plugins.server.check')}
          </Button>
        )}
      </div>
    </section>
  );
}
