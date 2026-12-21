import { ArrowLeft, CircleAlert, CircleCheck, KeyRound, LayoutDashboard, Monitor, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router';
import { useAssistants } from '../app/data';
import type { ShellContext } from '../app/shell';
import { ConfirmDialog, Dialog, Disclosure, RowMenu } from '../components/overlay';
import { Button, Field, Notice, Switch } from '../components/ui';
import { formatDate } from '../i18n/format';
import { OutLink } from '../i18n/links';
import { AccountDialog } from './account-dialog';
import type { CatalogPlugin, Server } from './catalog';
import {
  type Account,
  allPlugins,
  assign,
  type Installed,
  install,
  labelProblem,
  needsComputer,
  removeAccount,
  removePlugin,
  renameAccount,
  signInAgain,
  stateOf,
} from './library';
import { AccountUses, PluginIcon, PreviewNotice, StateMark, TierBadge, type Update, useLibrary } from './parts';
import { RemoveDialog } from './plugins-page';

// One plugin: what it is and holds and, once installed, its accounts and the assistants that use it.
export function PluginPage() {
  const { t } = useTranslation();
  const { pluginId } = useParams();
  const { me, space } = useOutletContext<ShellContext>();
  const [library, update] = useLibrary(me.user.id);
  const [removing, setRemoving] = useState(false);
  const navigate = useNavigate();
  if (!space) return null;
  const base = `/s/${space.id}/plugins`;
  const back = (
    <div>
      <Link className="icon-button" to={base} aria-label={t('plugins.back')} title={t('plugins.back')}>
        <ArrowLeft size={18} className="flip-rtl" aria-hidden="true" />
      </Link>
    </div>
  );
  const plugin = allPlugins(library).find((item) => item.id === pluginId);
  if (!plugin)
    return (
      <div className="page stack">
        {back}
        <Notice tone="error">{t('plugins.notFound')}</Notice>
      </div>
    );
  const installed = library.installed[plugin.id];
  const state = stateOf(plugin, installed);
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
      {plugin.tier === 'own' && <Notice tone="warning">{t('plugins.tierText.own')}</Notice>}
      {installed ? (
        <div className="row spread">
          <div className="stack-8">
            <StateMark state={state} />
            {state !== 'ready' && <span className="supporting">{t(`plugins.stateText.${state}`)}</span>}
          </div>
          <Button variant="danger-outline" onClick={() => setRemoving(true)}>
            {t('plugins.remove.action')}
          </Button>
        </div>
      ) : (
        <div>
          <Button variant="primary" onClick={() => update((now) => install(now, plugin.id))}>
            {t('plugins.install')}
          </Button>
        </div>
      )}
      <PreviewNotice />
      {installed && (
        <Accounts plugin={plugin} installed={installed} spaceId={space.id} update={update} apps={library.apps} />
      )}
      {installed && (
        <Assistants plugin={plugin} installed={installed} spaceId={space.id} update={update} spaceName={space.name} />
      )}
      <Includes plugin={plugin} />
      <About plugin={plugin} />
      {removing && (
        <RemoveDialog
          plugin={plugin}
          onClose={() => setRemoving(false)}
          onRemove={() => {
            update((now) => removePlugin(now, plugin.id));
            navigate(`${base}?tab=installed`);
          }}
        />
      )}
    </div>
  );
}

type SectionProps = { plugin: CatalogPlugin; installed: Installed; spaceId: string; update: Update };

function Accounts({ plugin, installed, spaceId, update, apps }: SectionProps & { apps: Record<string, string> }) {
  const { t } = useTranslation();
  const assistants = useAssistants(spaceId);
  const [adding, setAdding] = useState<Server | null>(null);
  const [renaming, setRenaming] = useState<Account | null>(null);
  const [removing, setRemoving] = useState<Account | null>(null);
  const servers = plugin.servers.filter((server) => server.signIn.length > 0);
  if (servers.length === 0) return null;
  return (
    <section className="stack">
      <div className="stack-8">
        <h2>{t('plugins.accounts.title')}</h2>
        <p className="supporting">{t('plugins.accounts.text')}</p>
      </div>
      {servers.map((server) => {
        const accounts = installed.accounts.filter((account) => account.server === server.id);
        return (
          <div key={server.id} className="stack-8">
            {servers.length > 1 && <h3 className="label">{server.name}</h3>}
            {accounts.length === 0 ? (
              <p className="supporting">{t('plugins.accounts.none')}</p>
            ) : (
              <ul className="list">
                {accounts.map((account) => (
                  <li key={account.id} className="plugin-account">
                    <span className="stack-4 grow">
                      <span className="label">
                        <bdi>{account.label}</bdi>
                      </span>
                      {account.state === 'problem' ? (
                        <>
                          <span className="status failed">
                            <CircleAlert size={16} aria-hidden="true" />
                            {t('plugins.accounts.problem')}
                          </span>
                          <span className="supporting">
                            {t('plugins.accounts.lastError', {
                              error: account.error ?? '',
                              when: account.at
                                ? formatDate(account.at, { dateStyle: 'medium', timeStyle: 'short' })
                                : '',
                            })}
                          </span>
                        </>
                      ) : (
                        <span className="status passed">
                          <CircleCheck size={16} aria-hidden="true" />
                          {t('plugins.accounts.connected')}
                        </span>
                      )}
                    </span>
                    {account.state === 'problem' && (
                      <Button onClick={() => update((now) => signInAgain(now, plugin.id, account.id))}>
                        {t('plugins.accounts.signInAgain')}
                      </Button>
                    )}
                    <RowMenu
                      label={t('plugins.accounts.more', { label: account.label })}
                      items={[
                        {
                          label: t('plugins.accounts.rename'),
                          icon: <Pencil size={16} aria-hidden="true" />,
                          onSelect: () => setRenaming(account),
                        },
                        {
                          label: t('plugins.accounts.signInAgain'),
                          icon: <KeyRound size={16} aria-hidden="true" />,
                          onSelect: () => update((now) => signInAgain(now, plugin.id, account.id)),
                        },
                        {
                          label: t('plugins.accounts.remove'),
                          icon: <Trash2 size={16} aria-hidden="true" />,
                          danger: true,
                          onSelect: () => setRemoving(account),
                        },
                      ]}
                    />
                  </li>
                ))}
              </ul>
            )}
            <div>
              <Button onClick={() => setAdding(server)}>
                {accounts.length === 0 ? t('plugins.accounts.add') : t('plugins.accounts.addAnother')}
              </Button>
            </div>
          </div>
        );
      })}
      {adding && (
        <AccountDialog
          plugin={plugin}
          server={adding}
          installed={installed}
          apps={apps}
          assistants={(assistants.data ?? []).filter((assistant) => installed.assistants[assistant.id])}
          update={update}
          onClose={() => setAdding(null)}
        />
      )}
      {renaming && (
        <RenameDialog
          account={renaming}
          installed={installed}
          onClose={() => setRenaming(null)}
          onSave={(label) => {
            update((now) => renameAccount(now, plugin.id, renaming.id, label));
            setRenaming(null);
          }}
        />
      )}
      {removing && (
        <ConfirmDialog
          open
          title={t('plugins.accounts.removeTitle', { label: removing.label })}
          body={<p>{t('plugins.accounts.removeText', { name: plugin.name })}</p>}
          confirmLabel={t('plugins.accounts.remove')}
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            update((now) => removeAccount(now, plugin.id, removing.id));
            setRemoving(null);
          }}
        />
      )}
    </section>
  );
}

function RenameDialog({
  account,
  installed,
  onClose,
  onSave,
}: {
  account: Account;
  installed: Installed;
  onClose: () => void;
  onSave: (label: string) => void;
}) {
  const { t } = useTranslation();
  const [label, setLabel] = useState(account.label);
  const [checked, setChecked] = useState(false);
  const problem = labelProblem(installed, account.server, label, account.id);
  return (
    <Dialog open title={t('plugins.accounts.renameTitle', { label: account.label })} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          setChecked(true);
          if (!problem) onSave(label);
        }}
      >
        <Field
          label={t('plugins.account.label')}
          error={checked && problem ? t(`plugins.account.label_${problem}`) : null}
        >
          {(props) => (
            <input
              {...props}
              className="input"
              dir="auto"
              maxLength={40}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
            />
          )}
        </Field>
        <div className="row spread">
          <Button variant="quiet" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit">
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Assistants({ plugin, installed, spaceId, update, spaceName }: SectionProps & { spaceName: string }) {
  const { t } = useTranslation();
  const assistants = useAssistants(spaceId);
  return (
    <section className="stack">
      <div className="stack-8">
        <h2>{t('plugins.assistants.title')}</h2>
        <p className="supporting">{t('plugins.assistants.text', { space: spaceName })}</p>
        {needsComputer(plugin) && <p className="supporting">{t('plugins.assistants.computer')}</p>}
      </div>
      <div className="stack-8">
        {assistants.data?.map((assistant) => (
          <div key={assistant.id} className="stack-8">
            <Switch
              label={assistant.name}
              checked={Boolean(installed.assistants[assistant.id])}
              onChange={(on) => update((now) => assign(now, plugin.id, assistant.id, on))}
            />
            <AccountUses
              plugin={plugin}
              installed={installed}
              assistantId={assistant.id}
              legend={t('plugins.assistants.accounts', { name: assistant.name })}
              update={update}
            />
          </div>
        ))}
      </div>
    </section>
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
        {plugin.commit && (
          <>
            <dt>{t('plugins.about.commit')}</dt>
            <dd>
              <code>{plugin.commit}</code>
            </dd>
          </>
        )}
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
