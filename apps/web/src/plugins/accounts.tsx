import {
  ACCOUNT_LABEL_MAX,
  type ManagedAccountStatus,
  type ManagedInstallation,
  type PluginView,
} from '@app/contracts';
import { Activity, CircleAlert, KeyRound, LogIn, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { ConfirmDialog, Dialog, RowMenu } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { commaList, formatDate, formatNumber } from '../i18n/format';
import { isOf, useCatalog } from './catalog';
import { ManagedConfiguration } from './configuration';
import { usePluginActions, usePlugins } from './data';
import { accountNeeds } from './parts';
import { envOf, ProgramVariables, type Variable } from './program-variables';
import { AppGuide, keyFor } from './server-dialog';
import { SignInAgain, SignInPanel } from './sign-in';

type Account = NonNullable<PluginView['server']>['accounts'][number];

// A server's accounts: each with its label and whether a key is saved or it is signed in; another can be added with its
// own key or sign-in, each renamed or removed (a server keeps one), its key changed, and a signed-in one signed in again.
export type PairAccount = (account?: Account) => void;
export function Accounts({
  plugin,
  row,
  pair,
  monitor = false,
}: {
  plugin: PluginView;
  row?: ManagedInstallation | undefined;
  pair?: PairAccount | null | undefined;
  monitor?: boolean;
}) {
  const { t } = useTranslation();
  const accounts = plugin.server?.accounts ?? [];
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Account | null>(null);
  const [removing, setRemoving] = useState<Account | null>(null);
  const [rekeying, setRekeying] = useState<Account | null>(null);
  const [again, setAgain] = useState<Account | null>(null);
  const { refetch } = usePlugins();
  const [check, setCheck] = useState<{ id: string; status?: ManagedAccountStatus; time?: Date; busy?: boolean }>();
  const checked = monitor && accounts.find((a) => a.id === check?.id);
  const inspect = async (id: string) => {
    const pending = { ...(check?.id === id ? check : {}), id, busy: true };
    setCheck(pending);
    const status = await api<ManagedAccountStatus>(
      'POST',
      `/api/plugins/managed/${plugin.id}/accounts/${id}/status`,
      {},
    ).catch(() => ({ result: 'unavailable' }) as const);
    const time = new Date();
    // A refused OAuth refresh can mark this account as needing sign-in.
    if (status.result === 'unavailable') await refetch();
    setCheck((current) => (current === pending ? { id, status, time } : current));
  };
  const status = check?.status;
  return (
    <section className="stack">
      <h2>{t('plugins.accounts.title')}</h2>
      <ul className="card list account-list">
        {accounts.map((account) => (
          <li key={account.id}>
            <span className="icon-tile" data-tone={account.needsSignIn ? 'warning' : undefined}>
              {account.needsSignIn ? (
                <CircleAlert size={18} aria-hidden="true" />
              ) : (
                <KeyRound size={18} aria-hidden="true" />
              )}
            </span>
            <span className="tight grow">
              <span className="label" dir="auto">
                {account.label || t('plugins.accounts.unlabelled')}
              </span>
              <span className={`supporting${account.needsSignIn ? ' account-warning' : ''}`}>
                {account.variables
                  ? account.variables.length > 0
                    ? t('plugins.program.saved', { names: commaList(account.variables) })
                    : t('plugins.program.savedNone')
                  : t(
                      account.needsSignIn
                        ? accountNeeds(account)
                        : account.signIn
                          ? 'plugins.accounts.signedIn'
                          : account.hasKey
                            ? 'plugins.accounts.keySaved'
                            : 'plugins.accounts.keyNone',
                    )}
              </span>
            </span>
            {pair !== null && account.needsSignIn && (
              <Button onClick={() => (pair ? pair(account) : (account.signIn ? setAgain : setRekeying)(account))}>
                {t(account.signIn ? 'plugins.accounts.signInAgain' : 'plugins.accounts.changeKey')}
              </Button>
            )}
            <ManagedConfiguration
              row={row}
              scope="account"
              id={account.id}
              name={account.label || t('plugins.accounts.unlabelled')}
            />
            <RowMenu
              label={t('plugins.accounts.more', { name: account.label || t('plugins.accounts.unlabelled') })}
              items={[
                ...(pair && monitor && !account.needsSignIn
                  ? [
                      {
                        label: t('plugins.managed.monitor.check'),
                        icon: <Activity size={16} aria-hidden="true" />,
                        onSelect: () => void inspect(account.id),
                      },
                    ]
                  : []),
                {
                  label: t('plugins.accounts.rename'),
                  icon: <Pencil size={16} aria-hidden="true" />,
                  onSelect: () => setRenaming(account),
                },
                ...(!account.signIn && !account.needsSignIn
                  ? [
                      {
                        label: t(
                          plugin.server?.program ? 'plugins.accounts.changeSettings' : 'plugins.accounts.changeKey',
                        ),
                        icon: <KeyRound size={16} aria-hidden="true" />,
                        onSelect: () => setRekeying(account),
                      },
                    ]
                  : []),
                ...(pair !== null && account.signIn && !account.needsSignIn
                  ? [
                      {
                        label: t('plugins.accounts.signInAgain'),
                        icon: <LogIn size={16} className="flip-rtl" aria-hidden="true" />,
                        onSelect: () => (pair ? pair(account) : setAgain(account)),
                      },
                    ]
                  : []),
                ...(pair !== null && (accounts.length > 1 || pair)
                  ? [
                      {
                        label: t('plugins.accounts.remove'),
                        icon: <Trash2 size={16} aria-hidden="true" />,
                        danger: true,
                        onSelect: () => setRemoving(account),
                      },
                    ]
                  : []),
              ]}
            />
          </li>
        ))}
        {pair !== null && (
          <li className="account-add">
            <button type="button" onClick={() => (pair ? pair() : setAdding(true))}>
              <Plus size={18} aria-hidden="true" />
              {t('plugins.accounts.add')}
            </button>
          </li>
        )}
      </ul>
      <p className="supporting">{t(plugin.server?.managed ? 'plugins.managed.private' : 'plugins.accounts.text')}</p>
      {accounts.length > 1 && (
        <div>
          <Button
            variant="quiet"
            onClick={() => {
              const heading = document.getElementById('plugin-assistants');
              heading?.scrollIntoView({ block: 'center' });
              heading?.focus({ preventScroll: true });
            }}
          >
            {t('plugins.access.choose')}
          </Button>
        </div>
      )}
      {pair && checked && check && (
        <Dialog open title={checked.label} onClose={() => setCheck(undefined)}>
          <div className="stack">
            <div role="status" className="tight">
              {checked.needsSignIn ? (
                <p>{t('plugins.managed.monitor.hint')}</p>
              ) : !status ? (
                <p>{t('common.loading')}</p>
              ) : status.result === 'ok' && check.time ? (
                <>
                  <p className="supporting">
                    {t('plugins.managed.monitor.checked', { time: formatDate(check.time, { timeStyle: 'short' }) })}
                  </p>
                  <ul className="list">
                    <li>
                      {t('plugins.managed.monitor.plugin')}
                      <strong>
                        {t(status.ready ? 'plugins.managed.monitor.ready' : 'plugins.managed.monitor.notReady')}
                      </strong>
                    </li>
                    <li>
                      {t('plugins.managed.monitor.account')}
                      <strong className="monitor-state" data-state={status.state}>
                        {t(`plugins.managed.monitor.${status.state}`)}
                      </strong>
                    </li>
                    <li>
                      {t('plugins.managed.monitor.pending')}
                      <strong>{formatNumber(status.pending)}</strong>
                    </li>
                  </ul>
                  {status.state === 'reconnect' && <p className="supporting">{t('plugins.managed.monitor.hint')}</p>}
                </>
              ) : (
                <p>
                  {t(
                    status.result === 'unsupported'
                      ? 'plugins.managed.monitor.unsupported'
                      : 'plugins.managed.monitor.unavailable',
                  )}
                </p>
              )}
            </div>
            <div className="row monitor-actions">
              <Button onClick={() => setCheck(undefined)}>{t('common.close')}</Button>
              {checked.needsSignIn || (status?.result === 'ok' && status.state === 'reconnect') ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    setCheck(undefined);
                    pair(checked);
                  }}
                >
                  {t('plugins.managed.monitor.action')}
                </Button>
              ) : (
                status &&
                status.result !== 'unsupported' && (
                  <Button busy={!!check.busy} onClick={() => void inspect(checked.id)}>
                    {t('plugins.managed.monitor.again')}
                  </Button>
                )
              )}
            </div>
          </div>
        </Dialog>
      )}
      {adding && <AccountDialog plugin={plugin} onClose={() => setAdding(false)} />}
      {renaming && <AccountDialog plugin={plugin} account={renaming} onClose={() => setRenaming(null)} />}
      {rekeying && <KeyDialog plugin={plugin} account={rekeying} onClose={() => setRekeying(null)} />}
      {again && <SignInAgain plugin={plugin} accountId={again.id} onClose={() => setAgain(null)} />}
      {removing && <RemoveAccount plugin={plugin} account={removing} onClose={() => setRemoving(null)} />}
    </section>
  );
}

// Adds an account (a label, the first account's label when it has none, and its key or, when the server's accounts
// sign in, its sign-in), or renames one.
function AccountDialog({ plugin, account, onClose }: { plugin: PluginView; account?: Account; onClose: () => void }) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const first = plugin.server?.accounts.find((each) => each.label === '');
  const needsFirst = !account && Boolean(first);
  const [label, setLabel] = useState(account?.label ?? '');
  const [firstLabel, setFirstLabel] = useState('');
  const signsIn = !account && Boolean(plugin.server?.accounts.some((each) => each.signIn));
  const entry = useCatalog().data?.plugins?.find((each) => isOf(plugin, each));
  const how = entry && 'server' in entry && entry.signIn.kind === 'app' ? entry.signIn : undefined;
  const [signIn, setSignIn] = useState<string | null>(null);
  const [headerName, setHeaderName] = useState('');
  const [headerValue, setHeaderValue] = useState('');
  // A program's variables rather than a key: the names that its other accounts have.
  const [variables, setVariables] = useState<Variable[]>(() =>
    [...new Set(plugin.server?.accounts.flatMap((each) => each.variables ?? []))].map((name) => ({ name, value: '' })),
  );
  const program = plugin.server?.program !== undefined;
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const keyed = !account && (headerName.trim() !== '' || headerValue.trim() !== '');
  const missing = (value: string) => (checked && !value.trim() ? t('plugins.skill.required') : null);
  const submit = async () => {
    setChecked(true);
    if (!label.trim() || (needsFirst && !firstLabel.trim())) return;
    if (keyed && (!headerName.trim() || !headerValue.trim())) return;
    if (signsIn && !signIn) return setFailed(t('plugins.signIn.first'));
    setBusy(true);
    setFailed(null);
    try {
      if (account) await actions.renameAccount(plugin.id, account.id, label);
      else
        await actions.addAccount(plugin.id, {
          label,
          ...(needsFirst && { firstLabel }),
          ...(keyed && { header: { name: headerName.trim(), value: headerValue.trim() } }),
          ...(signIn && { signIn }),
          ...(program && { env: envOf(variables) }),
        });
      onClose();
    } catch (error) {
      setFailed(errorText(error));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      busy={busy}
      title={t(account ? 'plugins.accounts.renameTitle' : 'plugins.accounts.addTitle')}
      onClose={onClose}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {needsFirst && (
          <Field
            label={t('plugins.accounts.firstLabel')}
            hint={t('plugins.accounts.firstHint')}
            error={missing(firstLabel)}
          >
            {(props) => (
              <input
                {...props}
                className="input"
                dir="auto"
                maxLength={ACCOUNT_LABEL_MAX}
                disabled={busy}
                value={firstLabel}
                onChange={(event) => setFirstLabel(event.target.value)}
              />
            )}
          </Field>
        )}
        <Field
          label={t(account ? 'plugins.accounts.label' : 'plugins.accounts.newLabel')}
          hint={t('plugins.accounts.labelHint')}
          error={missing(label)}
        >
          {(props) => (
            <input
              {...props}
              className="input"
              dir="auto"
              maxLength={ACCOUNT_LABEL_MAX}
              disabled={busy}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
            />
          )}
        </Field>
        {signsIn &&
          (signIn ? (
            <Notice tone="success">
              <p>{t('plugins.signIn.done')}</p>
            </Notice>
          ) : (
            <SignInPanel
              address={plugin.server?.address ?? ''}
              guide={how && <AppGuide how={how} />}
              busy={busy}
              onSignedIn={setSignIn}
            />
          ))}
        {!account && program && <ProgramVariables variables={variables} busy={busy} onChange={setVariables} />}
        {!account && !signsIn && !program && (
          <>
            <Field
              label={t('plugins.server.headerName')}
              hint={t('plugins.server.headerHint')}
              error={keyed ? missing(headerName) : null}
            >
              {(props) => (
                <input
                  {...props}
                  className="input"
                  dir="ltr"
                  spellCheck={false}
                  autoCapitalize="none"
                  maxLength={100}
                  disabled={busy}
                  value={headerName}
                  onChange={(event) => setHeaderName(event.target.value)}
                />
              )}
            </Field>
            <Field label={t('plugins.server.headerValue')} error={keyed ? missing(headerValue) : null}>
              {(props) => (
                <input
                  {...props}
                  className="input"
                  dir="ltr"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={4000}
                  disabled={busy}
                  value={headerValue}
                  onChange={(event) => setHeaderValue(event.target.value)}
                />
              )}
            </Field>
          </>
        )}
        {failed && (
          <Notice tone="error">
            <p dir="auto">{failed}</p>
          </Notice>
        )}
        <div className="row spread">
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" busy={busy}>
            {t(account ? 'common.save' : 'plugins.accounts.addAction')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// Gives an account another key in place of the one it has: the server is asked with it first. A program's account: all
// its keys and settings, typed again, as the saved ones are never shown.
export function KeyDialog({ plugin, account, onClose }: { plugin: PluginView; account: Account; onClose: () => void }) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const program = plugin.server?.program !== undefined;
  // How the catalog says that this server takes a key.
  const entry = useCatalog().data?.plugins?.find((each) => isOf(plugin, each));
  const how = entry && 'server' in entry && entry.signIn.kind === 'key' ? entry.signIn : undefined;
  const [typedName, setTypedName] = useState<string | null>(null);
  const headerName = typedName ?? how?.header ?? account.keyHeader ?? '';
  const [headerValue, setHeaderValue] = useState('');
  const [variables, setVariables] = useState<Variable[]>(() =>
    (account.variables ?? []).map((name) => ({ name, value: '' })),
  );
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const missing = (value: string) => (checked && !value.trim() ? t('plugins.skill.required') : null);
  const submit = async () => {
    setChecked(true);
    if (!program && (!headerName.trim() || !headerValue.trim())) return;
    setBusy(true);
    setFailed(null);
    try {
      await actions.changeKey(
        plugin.id,
        account.id,
        program
          ? { env: envOf(variables) }
          : { header: { name: headerName.trim(), value: keyFor(how, headerValue.trim()) } },
      );
      onClose();
    } catch (error) {
      setFailed(errorText(error));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      busy={busy}
      title={t(program ? 'plugins.accounts.changeSettingsTitle' : 'plugins.accounts.changeKeyTitle', {
        name: account.label || t('plugins.accounts.unlabelled'),
      })}
      onClose={onClose}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p className="supporting">
          {t(program ? 'plugins.accounts.changeSettingsText' : 'plugins.accounts.changeKeyText')}
        </p>
        {program ? (
          <ProgramVariables variables={variables} busy={busy} onChange={setVariables} />
        ) : (
          <>
            {!how && (
              <Field
                label={t('plugins.accounts.keyHeader')}
                hint={t('plugins.accounts.keyHeaderHint')}
                error={missing(headerName)}
              >
                {(props) => (
                  <input
                    {...props}
                    className="input"
                    dir="ltr"
                    spellCheck={false}
                    autoCapitalize="none"
                    maxLength={100}
                    disabled={busy}
                    value={headerName}
                    onChange={(event) => setTypedName(event.target.value)}
                  />
                )}
              </Field>
            )}
            <Field label={t('plugins.accounts.newKey')} error={missing(headerValue)}>
              {(props) => (
                <input
                  {...props}
                  className="input"
                  dir="ltr"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={4000}
                  disabled={busy}
                  value={headerValue}
                  onChange={(event) => setHeaderValue(event.target.value)}
                />
              )}
            </Field>
          </>
        )}
        {failed && (
          <Notice tone="error">
            <p dir="auto">{failed}</p>
          </Notice>
        )}
        <div className="row spread">
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" busy={busy}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RemoveAccount({ plugin, account, onClose }: { plugin: PluginView; account: Account; onClose: () => void }) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <ConfirmDialog
      open
      busy={busy}
      title={t('plugins.accounts.removeTitle', { name: account.label || t('plugins.accounts.unlabelled') })}
      body={
        <>
          <p>{t('plugins.accounts.removeText')}</p>
          {Object.values(plugin.accountGrants ?? {}).some(
            (grant) => grant[account.id] && Object.keys(grant).length === 1,
          ) && <p>{t('plugins.accounts.removeAccess')}</p>}
          {account.signIn && !plugin.server?.managed && <p>{t('plugins.accounts.removeSignIn')}</p>}
          {failed && (
            <Notice tone="error">
              <p dir="auto">{failed}</p>
            </Notice>
          )}
        </>
      }
      confirmLabel={t('plugins.accounts.remove')}
      onConfirm={() => {
        setBusy(true);
        setFailed(null);
        actions.removeAccount(plugin.id, account.id).then(onClose, (error) => {
          setFailed(errorText(error));
          setBusy(false);
        });
      }}
      onClose={onClose}
    />
  );
}
