import { type PluginView, SERVER_TOOLS_PER_REPLY, type ServerCheck } from '@app/contracts';
import { ArrowLeft, LayoutDashboard, Monitor, Pencil } from 'lucide-react';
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
import { type CatalogPlugin, catalog } from './catalog';
import { usePluginActions, usePlugins } from './data';
import { PluginIcon, TierBadge, ToolList } from './parts';
import { RemoveDialog } from './plugins-page';
import { SkillDialog } from './skill-dialog';

// One plugin: a sample of the catalog, which shows what it holds, or one of the person's own, which they change and
// give to assistants.
export function PluginPage() {
  const { t } = useTranslation();
  const { pluginId } = useParams();
  const { space } = useOutletContext<ShellContext>();
  const plugins = usePlugins();
  if (!space) return null;
  const base = `/s/${space.id}/plugins`;
  const back = (
    <div>
      <Link className="icon-button" to={base} aria-label={t('plugins.back')} title={t('plugins.back')}>
        <ArrowLeft size={18} className="flip-rtl" aria-hidden="true" />
      </Link>
    </div>
  );
  const sample = catalog.plugins.find((item) => item.id === pluginId);
  if (sample) return <SamplePage plugin={sample} back={back} />;
  if (plugins.isPending) return null;
  const own = plugins.data?.find((item) => item.id === pluginId);
  // Removed here a moment ago: the page is leaving.
  if (!own && plugins.isFetching) return null;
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

function SamplePage({ plugin, back }: { plugin: CatalogPlugin; back: React.ReactNode }) {
  const { t } = useTranslation();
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
            <span className="supporting">
              <Trans i18nKey="plugins.by" values={{ publisher: plugin.publisher }} components={{ name: <bdi /> }} />
            </span>
            <TierBadge tier={plugin.tier} />
          </div>
        </div>
      </div>
      <p dir="auto">{plugin.description}</p>
      <Notice>
        <p>{t('plugins.sample')}</p>
      </Notice>
      <Includes plugin={plugin} />
      <About plugin={plugin} />
    </div>
  );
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
            <TierBadge tier={plugin.kind} />
          </div>
        </div>
      </div>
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
      <Assistants plugin={plugin} spaceId={spaceId} spaceName={spaceName} />
      {plugin.skills.length > 0 && (
        <section className="stack">
          <h2>{t('plugins.includes.title')}</h2>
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
          <UseSwitch key={assistant.id} plugin={plugin} assistantId={assistant.id} label={assistant.name} />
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

function Includes({ plugin }: { plugin: CatalogPlugin }) {
  const { t } = useTranslation();
  return (
    <section className="stack">
      <h2>{t('plugins.includes.title')}</h2>
      {plugin.skills.length > 0 && (
        <div className="stack-8">
          <h3 className="label">{t('plugins.skillCount', { count: plugin.skills.length })}</h3>
          <ul className="list">
            {plugin.skills.map((skill) => (
              <li key={skill.name}>
                <span className="stack-4 grow">
                  <span className="label">
                    <bdi>{skill.name}</bdi>
                  </span>
                  <span className="supporting">{skill.description}</span>
                  {skill.instructions && (
                    <Disclosure label={t('plugins.includes.instructions')}>
                      <p className="plugin-instructions" dir="auto">
                        {skill.instructions}
                      </p>
                    </Disclosure>
                  )}
                </span>
                {skill.needsComputer && (
                  <span className="badge plugin-badge">
                    <Monitor size={14} aria-hidden="true" />
                    {t('plugins.includes.inComputer')}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {plugin.servers.map((server) => (
        <div key={server.id} className="stack-8">
          <h3 className="label">{t('plugins.includes.toolsOf', { count: server.tools.length, name: server.name })}</h3>
          {server.runs !== 'remote' && <p className="supporting">{t(`plugins.includes.runs.${server.runs}`)}</p>}
          {server.signIn.length > 0 && <p className="supporting">{t('plugins.includes.account')}</p>}
          <ul className="list">
            {server.tools.map((tool) => (
              <li key={tool.name}>
                <span className="stack-4 grow">
                  <code className="plugin-tool">{tool.name}</code>
                  <span className="supporting">{tool.description}</span>
                </span>
                <span className="row">
                  {tool.view && (
                    <span className="badge plugin-badge">
                      <LayoutDashboard size={14} aria-hidden="true" />
                      {t('plugins.includes.view')}
                    </span>
                  )}
                  <span className="badge">{t(tool.writes ? 'plugins.includes.writes' : 'plugins.includes.reads')}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {plugin.unused && plugin.unused.length > 0 && (
        <p className="supporting">
          {t('plugins.includes.unused', {
            parts: plugin.unused.map((part) => t(`plugins.parts.${part}`)).join(t('sidebar.listSeparator')),
          })}
        </p>
      )}
    </section>
  );
}

function About({ plugin }: { plugin: CatalogPlugin }) {
  const { t } = useTranslation();
  return (
    <section className="stack-8">
      <h2>{t('plugins.about.title')}</h2>
      <dl className="plugin-facts">
        {plugin.version && (
          <>
            <dt>{t('plugins.about.version')}</dt>
            <dd>{plugin.version}</dd>
          </>
        )}
        <dt>{t('plugins.about.updated')}</dt>
        <dd>{formatDate(plugin.updated, { dateStyle: 'medium', timeZone: 'UTC' })}</dd>
        {plugin.source && (
          <>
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
          </>
        )}
        {plugin.license && (
          <>
            <dt>{t('plugins.about.license')}</dt>
            <dd>{plugin.license}</dd>
          </>
        )}
      </dl>
    </section>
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
  const offered = (plugin.tools ?? []).filter(
    (tool) => !tool.leftOut && Object.values(tool.rules ?? {}).some((rule) => rule !== 'block'),
  ).length;
  if (!server) return null;
  return (
    <>
      <section className="stack">
        <h2>{t('plugins.server.tools')}</h2>
        <p className="supporting">{t('plugins.server.rules', { count: SERVER_TOOLS_PER_REPLY })}</p>
        {offered > SERVER_TOOLS_PER_REPLY && (
          <Notice tone="warning">
            <p>{t('plugins.server.tooMany', { count: SERVER_TOOLS_PER_REPLY })}</p>
          </Notice>
        )}
        <ToolList
          tools={plugin.tools ?? []}
          accounts={server.accounts}
          onRule={async (tool, accountId, rule) => {
            if (tool.id) await actions.setRule(plugin.id, tool.id, accountId, rule);
          }}
        />
      </section>
      <Accounts plugin={plugin} />
      <CheckAgain plugin={plugin} />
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
          <dt>{t('plugins.server.address')}</dt>
          <dd>
            <code dir="ltr">{server.address}</code>
          </dd>
          <dt>{t('plugins.about.added')}</dt>
          <dd>{formatDate(plugin.createdAt, { dateStyle: 'medium' })}</dd>
        </dl>
      </section>
    </>
  );
}

// Reads the server again and lists what changed since its tools were saved; Accept saves them as the check showed
// them, and new and changed tools ask first again.
function CheckAgain({ plugin }: { plugin: PluginView }) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const [check, setCheck] = useState<ServerCheck | null>(null);
  const [busy, setBusy] = useState<'check' | 'accept' | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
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
      <h2>{t('plugins.server.checkTitle')}</h2>
      <p className="supporting">{t('plugins.server.checkText')}</p>
      {check && check.changes.length === 0 && <p>{t('plugins.server.noChanges')}</p>}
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
        {check && check.changes.length > 0 ? (
          <Button
            variant="primary"
            busy={busy === 'accept'}
            disabled={busy !== null}
            onClick={() => void run('accept')}
          >
            {t('plugins.server.accept')}
          </Button>
        ) : (
          <Button busy={busy === 'check'} disabled={busy !== null} onClick={() => void run('check')}>
            {t('plugins.server.check')}
          </Button>
        )}
      </div>
    </section>
  );
}
