import {
  type AssistantView,
  type ManagedInstallation,
  type PluginView,
  SERVER_TOOLS_PER_REPLY,
  type ServerCheck,
} from '@app/contracts';
import { ArrowLeft, Check, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate, useOutletContext, useParams } from 'react-router';
import { errorText } from '../api';
import { ModeNote } from '../app/approvals-page';
import { useAssistants } from '../app/data';
import type { ShellContext } from '../app/shell';
import { AssistantMark } from '../components/kite';
import { Disclosure, RowMenu } from '../components/overlay';
import { PageHead } from '../components/page-head';
import { LoadProblem } from '../components/page-state';
import { Button, Notice, Switch } from '../components/ui';
import { commaList, formatDate, isolate } from '../i18n/format';
import { OutLink } from '../i18n/links';
import { AccountAccess, needsAccountChoice } from './account-access';
import { Accounts, type PairAccount } from './accounts';
import { isSame, useCatalog } from './catalog';
import { CatalogPage } from './catalog-page';
import { ManagedConfiguration } from './configuration';
import { useManaged, usePluginActions, usePlugins } from './data';
import { PackageServers } from './package-servers';
import { PackageUpdate } from './package-update';
import { PluginIcon, TierBadge, ToolRules } from './parts';
import { RemoveDialog } from './plugins-page';
import { ProgramFacts } from './program-dialog';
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
    <Link className="icon-button" to={base} aria-label={t('plugins.back')} title={t('plugins.back')}>
      <ArrowLeft size={18} className="flip-rtl" aria-hidden="true" />
    </Link>
  );
  if (plugins.isPending) return null;
  const own = plugins.data?.find((item) => item.id === pluginId);
  if (own?.server?.managed) return <OpenManaged base={base} id={own.id} />;
  const entry = catalog.data?.plugins?.find((item) => item.id === pluginId);
  if (!own && entry) return <CatalogPage entry={entry} back={back} base={base} />;
  // Removed here a moment ago: the page is leaving.
  if (!own && (plugins.isFetching || catalog.isPending)) return null;
  if (!own)
    return (
      <div className="page stack">
        <div>{back}</div>
        <LoadProblem
          error={plugins.error}
          title={t('plugins.loadFailed')}
          gone={t('plugins.notFound')}
          whole
          busy={plugins.isFetching}
          onRetry={() => void plugins.refetch()}
        />
      </div>
    );
  return <OwnPage plugin={own} back={back} base={base} spaceId={space.id} spaceName={space.name} />;
}

function OpenManaged({ base, id }: { base: string; id: string }) {
  const managed = useManaged();
  const row = managed.data?.installations.find((item) => item.id === id);
  if (managed.isPending) return null;
  return <Navigate replace to={row ? `${base}/managed/${row.plugin}` : base} />;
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
      <PageHead
        back={
          <>
            {back}
            <PluginIcon plugin={plugin} />
          </>
        }
        title={<bdi>{plugin.name}</bdi>}
        intro={
          <span className="row">
            <TierBadge tier={entry?.tier ?? (plugin.server?.program ? 'program' : plugin.kind)} />
            {plugin.server && !plugin.server.program && (
              <bdi dir="ltr">{URL.parse(plugin.server.address)?.host ?? plugin.server.address}</bdi>
            )}
          </span>
        }
        action={
          <div className="row">
            {editable && (
              <Button onClick={() => setEditing(true)}>
                <Pencil size={16} aria-hidden="true" />
                {t('plugins.skill.edit')}
              </Button>
            )}
            <RowMenu
              label={t('plugins.more', { name: plugin.name })}
              items={[
                {
                  label: t('plugins.remove.action'),
                  icon: <Trash2 size={16} aria-hidden="true" />,
                  danger: true,
                  onSelect: () => setRemoving(true),
                },
              ]}
            />
          </div>
        }
      />
      {plugin.blocked && (
        <Notice tone="error">
          <p>{t('plugins.blocked.text')}</p>
          <p dir="auto">{plugin.blocked}</p>
        </Notice>
      )}
      {plugin.server?.lastError && (
        <Notice tone="warning">
          <p dir="auto">
            {t('plugins.server.lastError', {
              when: formatDate(plugin.server.lastErrorAt ?? plugin.updatedAt, {
                dateStyle: 'medium',
                timeStyle: 'short',
              }),
            })}{' '}
            <bdi>{plugin.server.lastError}</bdi>
          </p>
        </Notice>
      )}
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
                  {skill.lastUsedAt && (
                    <span className="supporting">
                      {t('plugins.includes.used', { date: formatDate(skill.lastUsedAt, { dateStyle: 'medium' }) })}
                    </span>
                  )}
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
export function Assistants({
  plugin,
  spaceId,
  spaceName,
  row,
}: {
  plugin: PluginView;
  spaceId: string;
  spaceName: string;
  row?: ManagedInstallation;
}) {
  const { t } = useTranslation();
  const assistants = useAssistants(spaceId);
  return (
    <section className="stack">
      <div className="stack-8">
        <h2 id="plugin-assistants" tabIndex={-1}>
          {t('plugins.assistants.title')}
        </h2>
        <p className="supporting">{t('plugins.assistants.text', { space: spaceName })}</p>
        {plugin.installation?.available === false && <p className="supporting">{t('plugins.managed.offline')}</p>}
      </div>
      {assistants.isError && (
        <Notice tone="error">
          <p>{errorText(assistants.error)}</p>
        </Notice>
      )}
      <div className="use-chips">
        {assistants.data?.map((assistant) => (
          <UseChip key={`${plugin.id}:${assistant.id}`} plugin={plugin} assistant={assistant} row={row} />
        ))}
      </div>
    </section>
  );
}

// Whether an assistant uses a plugin: the position asked for, shown until the server has answered and the list is read
// again.
function useAssign(plugin: PluginView, assistantId: string, name: string) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const [editing, setEditing] = useState(false);
  const [asked, setAsked] = useState<boolean | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const assigned = plugin.assistants.includes(assistantId);
  const grants = plugin.accountGrants?.[assistantId];
  const labels = plugin.server?.accounts.filter(({ id }) => grants?.[id]).map(({ label }) => label);
  return {
    on: asked ?? assigned,
    disabled: !assigned && plugin.installation?.available === false,
    busy: asked !== null,
    failed,
    access: plugin.server && (
      <>
        {assigned && (needsAccountChoice(plugin) || !!plugin.tools?.length) && (
          <div className="row">
            {needsAccountChoice(plugin) && labels?.length ? (
              <span className="supporting">{commaList(labels)}</span>
            ) : null}
            <Button
              variant="tonal"
              disabled={asked !== null}
              aria-label={t('plugins.access.editLabel', { name: isolate(name) })}
              onClick={() => setEditing(true)}
            >
              {t('plugins.access.edit')}
            </Button>
          </div>
        )}
        {editing && (
          <AccountAccess plugin={plugin} assistantId={assistantId} name={name} onClose={() => setEditing(false)} />
        )}
      </>
    ),
    change: async (on: boolean) => {
      setFailed(null);
      if (on && needsAccountChoice(plugin)) return setEditing(true);
      setAsked(on);
      try {
        await actions.assign(plugin.id, assistantId, on);
      } catch (error) {
        setFailed(errorText(error));
      } finally {
        setAsked(null);
      }
    },
  };
}

// An assistant's face, pressed to let it use the plugin or not.
function UseChip({
  plugin,
  assistant,
  row,
}: {
  plugin: PluginView;
  assistant: AssistantView;
  row: ManagedInstallation | undefined;
}) {
  const { t } = useTranslation();
  const use = useAssign(plugin, assistant.id, assistant.name);
  return (
    <div className="stack-4">
      <button
        type="button"
        className="use-chip"
        aria-pressed={use.on}
        disabled={use.disabled}
        aria-busy={use.busy}
        onClick={() => {
          if (!use.busy) void use.change(!use.on);
        }}
      >
        <AssistantMark assistant={assistant} size="small" />
        <span className="tight">
          <bdi>{assistant.name}</bdi>
          {plugin.server?.program && !assistant.computerOn && (
            <span className="supporting">{t('plugins.program.needsComputer')}</span>
          )}
        </span>
        {use.on && <Check size={16} aria-hidden="true" />}
      </button>
      {use.access}
      {use.on && !use.busy && (
        <ManagedConfiguration row={row} scope="assistant" id={assistant.id} name={assistant.name} />
      )}
      {use.failed && (
        <p className="field-error" role="alert">
          {use.failed}
        </p>
      )}
    </div>
  );
}

// One assistant's use of one plugin, saved when switched.
export function UseSwitch({
  plugin,
  row,
  assistantId,
  assistantName,
  label,
  description,
}: {
  plugin: PluginView;
  row?: ManagedInstallation | undefined;
  assistantId: string;
  assistantName: string;
  label: string;
  description?: string;
}) {
  const use = useAssign(plugin, assistantId, plugin.installation ? assistantName : label);
  const { t } = useTranslation();
  return (
    <div className="stack-8">
      <Switch
        label={label}
        description={plugin.installation?.available === false ? t('plugins.managed.offline') : description}
        checked={use.on}
        disabled={use.disabled}
        busy={use.busy}
        onChange={(on) => void use.change(on)}
      />
      {use.access}
      {use.on && !use.busy && (
        <ManagedConfiguration row={row} scope="assistant" id={assistantId} name={assistantName} />
      )}
      {use.failed && (
        <p className="field-error" role="alert">
          {use.failed}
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

// A server: its accounts, its tools with their rules, its changes and its address.
export function ServerAbout({
  plugin,
  row,
  pair,
  monitor = false,
}: {
  plugin: PluginView;
  row?: ManagedInstallation;
  pair?: PairAccount | null;
  monitor?: boolean;
}) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const { me } = useOutletContext<ShellContext>();
  const [chosen, setChosen] = useState('');
  const server = plugin.server;
  if (!server) return null;
  // The account whose rules are shown.
  const account = server.accounts.find((one) => one.id === chosen) ?? server.accounts[0];
  return (
    <>
      {!plugin.installation && <Accounts plugin={plugin} row={row} pair={pair} monitor={monitor} />}
      {(!plugin.installation || !!plugin.tools?.length) && (
        <section className="stack">
          <div className="tool-rules-head">
            <h2>{t('plugins.server.tools')}</h2>
            {server.accounts.length > 1 && (
              <fieldset className="plain-fieldset">
                <legend className="visually-hidden">{t('plugins.tools.account')}</legend>
                <div className="segmented">
                  {server.accounts.map((one) => (
                    <label key={one.id} className="segment">
                      <input
                        type="radio"
                        className="visually-hidden"
                        name={`account-${plugin.id}`}
                        checked={one === account}
                        onChange={() => setChosen(one.id)}
                      />
                      <bdi>{one.label || t('plugins.accounts.unlabelled')}</bdi>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </div>
          <ModeNote mode={me.user.approvalMode} />
          <ToolRules
            tools={plugin.tools ?? []}
            narrowOnly={plugin.installation?.available === false}
            account={plugin.installation ? { id: plugin.installation.target } : account}
            onRule={async (tool, accountId, rule) => {
              if (tool.id) await actions.setRule(plugin.id, tool.id, accountId, rule);
            }}
          />
          <p className="supporting">{t('plugins.server.rules', { count: SERVER_TOOLS_PER_REPLY })}</p>
        </section>
      )}
      {!plugin.blocked && pair !== null && <CheckAgain plugin={plugin} />}
      <section className="stack-8">
        <h2>{t('plugins.about.title')}</h2>
        <dl className="plugin-facts">
          {server.program ? (
            <ProgramFacts program={server.program} page={server.address} />
          ) : (
            !server.managed && (
              <>
                <dt>{t('plugins.server.address')}</dt>
                <dd>
                  <code dir="ltr">{server.address}</code>
                </dd>
              </>
            )
          )}
          <dt>{t('plugins.about.added')}</dt>
          <dd>{formatDate(plugin.createdAt, { dateStyle: 'medium' })}</dd>
        </dl>
      </section>
    </>
  );
}

// Reads the server again (or looks for another version of a program) and lists what changed since its tools were saved.
// Accept saves them as the check showed them, and new and changed tools ask first again.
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
      {program && busy && <p>{t('plugins.program.checking')}</p>}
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
              </span>
            </li>
          ))}
        </ul>
      )}
      {failed && (
        <Notice tone="error">
          <p dir="auto">{failed}</p>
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
