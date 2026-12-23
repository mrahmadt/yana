import {
  type SshInput,
  SshInputSchema,
  type SshItem,
  type SshTest,
  sshProblems,
  type VaultProblems,
} from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { FileUp, PlugZap, ShieldCheck } from 'lucide-react';
import { type FormEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { MoreOptions } from '../components/more-options';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { Foot, Note, Peek, TextField, useForm, useSave } from './vault-card';
import { ExpiresField } from './vault-copy';
import { Detail, KindTile, NO_FILL, SecretDetail, showProblems, useName, VaultPromise } from './vault-parts';

// SSH keys: a key for one server. Yana connects with it; the assistants never see it.

export const serverOf = (item: SshItem) =>
  `${item.username}@${item.address.includes(':') ? `[${item.address}]` : item.address}${item.port === 22 ? '' : `:${item.port}`}`;

export function SshDetails({ item, path }: { item: SshItem; path: string }) {
  const { t } = useTranslation();
  return (
    <>
      <Detail label={t('vault.ssh.server')} mono copy={item.address}>
        {item.address}
      </Detail>
      <Detail label={t('vault.ssh.username')} mono copy={item.username}>
        {item.username}
      </Detail>
      {item.port !== 22 && (
        <Detail label={t('vault.ssh.port')} mono>
          {item.port}
        </Detail>
      )}
      <Detail label={t('vault.ssh.publicKey')} mono copy={item.publicKey}>
        {item.publicKey}
      </Detail>
      <SecretDetail
        label={t('vault.ssh.privateKey')}
        what={t('vault.ssh.thePrivateKey')}
        mask={t('vault.login.masked')}
        item={item}
        path={path}
      />
      {item.passphrase && (
        <SecretDetail
          label={t('vault.ssh.passphrase')}
          what={t('vault.ssh.thePassphrase')}
          mask={t('vault.login.masked')}
          item={item}
          path={path}
          field="passphrase"
        />
      )}
    </>
  );
}

// The line a person runs on the server to let the key in: for the account they are signed in to.
const letIn = (publicKey: string) =>
  `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${publicKey}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;

// The command that prints the server's own identities.
const IDENTITIES = 'for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$f"; done';

// Adding the key to the server, testing it, and confirming which server it is.
export function SshConnection({ item, path, spaceId }: { item: SshItem; path: string; spaceId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<'test' | 'trust' | null>(null);
  const [test, setTest] = useState<{ of: string; found: SshTest } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // An answer about the item as it was before an edit says nothing now.
  const found = test?.of === item.updatedAt ? test.found : null;
  const run = async (what: 'test' | 'trust', work: () => Promise<void>) => {
    setBusy(what);
    setFailed(null);
    try {
      await work();
    } catch (cause) {
      setFailed(errorText(cause));
    } finally {
      setBusy(null);
    }
  };
  const check = () =>
    run('test', async () => {
      setTest(null);
      setTest({ of: item.updatedAt, found: await api<SshTest>('POST', `${path}/${item.id}/test`) });
    });
  const trust = (fingerprint: string) =>
    run('trust', async () => {
      await api<SshItem>('PUT', `${path}/${item.id}/fingerprint`, { fingerprint });
      await queryClient.invalidateQueries({ queryKey: ['vault', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['vault-history', item.id] });
    });
  const unknown = found?.result === 'new' || found?.result === 'changed' ? found.fingerprint : undefined;
  const values = { address: item.address, port: String(item.port), user: item.username };
  const testButton = (
    <Button
      variant={item.fingerprint || unknown ? 'secondary' : 'primary'}
      busy={busy === 'test'}
      disabled={busy !== null}
      onClick={() => void check()}
    >
      <PlugZap size={16} aria-hidden="true" />
      {t(found ? 'vault.ssh.testAgain' : 'vault.ssh.test')}
    </Button>
  );
  return (
    <section className="stack-8">
      <h2>{t('vault.ssh.connection')}</h2>
      <div className="card stack ssh-connection">
        {found?.result === 'changed' ? null : item.fingerprint ? (
          <div className="ssh-ready">
            <ShieldCheck size={18} aria-hidden="true" />
            <div className="stack-4">
              <p className="label">{t('vault.ssh.ready')}</p>
              <p className="supporting">{t('vault.ssh.readyHint')}</p>
              <p className="supporting vault-mono ssh-print" dir="ltr">
                {item.fingerprint}
              </p>
            </div>
          </div>
        ) : (
          <>
            <div className="stack-4">
              <h3 className="label">{t('vault.ssh.step1')}</h3>
              <p className="supporting">{t('vault.ssh.step1Hint', values)}</p>
            </div>
            <dl className="ssh-command">
              <Detail label={t('vault.ssh.command')} mono copy={letIn(item.publicKey)}>
                {letIn(item.publicKey)}
              </Detail>
            </dl>
            <div className="stack-4">
              <h3 className="label">{t('vault.ssh.step2')}</h3>
              <p className="supporting">{t('vault.ssh.step2Hint')}</p>
            </div>
          </>
        )}
        {failed && <Notice tone="error">{failed}</Notice>}
        {found && !unknown && (
          <Notice tone={found.result === 'ok' ? 'success' : 'error'}>
            <p>{t(`vault.ssh.results.${found.result}`, values)}</p>
          </Notice>
        )}
        {unknown && (
          <Notice tone="warning">
            <p className="label">{t(`vault.ssh.results.${found?.result === 'changed' ? 'changed' : 'new'}`, values)}</p>
            <p>{t(found?.result === 'changed' ? 'vault.ssh.changedHint' : 'vault.ssh.newHint')}</p>
            <p className="vault-mono ssh-print" dir="ltr">
              {unknown}
            </p>
            <p className="supporting">{t('vault.ssh.compare')}</p>
            <p className="supporting vault-mono ssh-print" dir="ltr">
              {IDENTITIES}
            </p>
          </Notice>
        )}
        <div className="row">
          {unknown && (
            <Button
              variant={found?.result === 'changed' ? 'danger' : 'primary'}
              busy={busy === 'trust'}
              disabled={busy !== null}
              onClick={() => void trust(unknown)}
            >
              {t(found?.result === 'changed' ? 'vault.ssh.trustNew' : 'vault.ssh.trust')}
            </Button>
          )}
          {testButton}
        </div>
      </div>
    </section>
  );
}

export function SshForm({
  path,
  spaceId,
  item,
  onClose,
}: {
  path: string;
  spaceId: string;
  item: SshItem | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const form = useForm({
    address: item?.address ?? '',
    port: String(item?.port ?? 22),
    username: item?.username ?? '',
    key: '',
    passphrase: '',
    note: item?.note ?? '',
  });
  const [from, setFrom] = useState<'keep' | 'make' | 'own'>(item ? 'keep' : 'make');
  const [expires, setExpires] = useState(item?.expires ?? '');
  const [peek, setPeek] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const save = useSave(path, spaceId, item, true);
  const { draft, set, problems, id } = form;
  const name = useName(item, draft.address.trim());
  const problem = (field: keyof VaultProblems) => (problems[field] ? t(`vault.problems.${problems[field]}`) : null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body: SshInput = {
      title: name.saved,
      note: draft.note,
      address: draft.address,
      port: Number(draft.port) || 0,
      username: draft.username,
      make: from === 'make',
      ...(from === 'own' && { key: draft.key, ...(draft.passphrase && { passphrase: draft.passphrase }) }),
    };
    const found = sshProblems(SshInputSchema.parse(body), from === 'keep');
    if (found.address) delete found.title;
    form.setFailed(null);
    if (Object.keys(found).length) return showProblems(event.currentTarget, () => form.setProblems(found));
    form.setProblems(found);
    form.setBusy(true);
    try {
      await save({ ...body, expires: expires || null }, 'ssh');
      onClose();
    } catch (cause) {
      form.setFailed(errorText(cause).replace(/^(key|passphrase): /, ''));
    } finally {
      form.setBusy(false);
    }
  };

  const mono = { className: 'input vault-mono', dir: 'ltr', spellCheck: false, autoCapitalize: 'none' } as const;
  return (
    <Dialog
      open
      busy={form.busy}
      icon={<KindTile kind="ssh" />}
      title={item ? t('vault.form.editTitle', { title: item.title }) : t('vault.ssh.addTitle')}
      onClose={onClose}
    >
      <form className="stack vault-form" onSubmit={submit} noValidate autoComplete="off">
        {form.failed && <Notice tone="error">{form.failed}</Notice>}
        <TextField
          id={id('address')}
          label={t('vault.ssh.server')}
          hint={t('vault.ssh.serverHint')}
          problem={problem('address')}
          value={draft.address}
          onChange={(address) => set({ address })}
          input={{ ...mono, placeholder: t('vault.ssh.serverPlaceholder') }}
        />
        <TextField
          id={id('username')}
          label={t('vault.ssh.username')}
          hint={t('vault.ssh.usernameHint')}
          problem={problem('username')}
          value={draft.username}
          onChange={(username) => set({ username })}
          input={mono}
        />
        <fieldset className="plain-fieldset stack-8">
          <legend className="label">{t('vault.ssh.key')}</legend>
          {(item ? (['keep', 'make', 'own'] as const) : (['make', 'own'] as const)).map((way) => (
            <label key={way} className="choice">
              <input type="radio" name={id('from')} checked={from === way} onChange={() => setFrom(way)} />
              <span className="tight">
                <span className="label">{t(`vault.ssh.${way}`)}</span>
                <span className="supporting">{t(`vault.ssh.${way}Hint`)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {from === 'own' && (
          <>
            <Field label={t('vault.ssh.privateKey')} hint={t('vault.ssh.privateKeyHint')} error={problem('key')}>
              {(props) => (
                <textarea
                  {...props}
                  {...NO_FILL}
                  className="textarea vault-mono"
                  rows={5}
                  dir="ltr"
                  spellCheck={false}
                  maxLength={32_768}
                  value={draft.key}
                  onChange={(event) => set({ key: event.target.value })}
                />
              )}
            </Field>
            <div>
              <Button onClick={() => file.current?.click()}>
                <FileUp size={16} aria-hidden="true" />
                {t('vault.ssh.fromFile')}
              </Button>
              <input
                ref={file}
                type="file"
                hidden
                onChange={async (event) => {
                  const chosen = event.target.files?.[0];
                  event.target.value = '';
                  if (chosen) set({ key: chosen.size > 32_768 ? '' : await chosen.text() });
                  if (chosen && chosen.size > 32_768) form.setFailed(t('vault.problems.keyNotSsh'));
                }}
              />
            </div>
            <TextField
              id={id('passphrase')}
              label={t('vault.ssh.passphraseOptional')}
              hint={t('vault.ssh.passphraseHint')}
              problem={problem('passphrase')}
              value={draft.passphrase}
              onChange={(passphrase) => set({ passphrase })}
              input={{ ...mono, type: peek ? 'text' : 'password' }}
              after={<Peek peek={peek} onToggle={() => setPeek(!peek)} />}
            />
          </>
        )}
        <TextField
          id={id('title')}
          label={t('vault.form.title')}
          hint={t('vault.ssh.titleHint')}
          problem={problem('title')}
          value={name.shown}
          onChange={name.set}
          input={{ placeholder: name.saved || t('vault.ssh.titleFrom') }}
        />
        <MoreOptions
          what={t('vault.ssh.more')}
          startOpen={Boolean(item && (item.port !== 22 || item.note || item.expires))}
          problems={problems}
          fields={['port']}
        >
          <TextField
            id={id('port')}
            label={t('vault.ssh.port')}
            hint={t('vault.ssh.portHint')}
            problem={problem('port')}
            value={draft.port}
            onChange={(port) => set({ port })}
            input={{ ...mono, inputMode: 'numeric' }}
          />
          <Note value={draft.note} onChange={(note) => set({ note })} />
          <ExpiresField value={expires} onChange={setExpires} />
        </MoreOptions>
        <VaultPromise>{t('vault.ssh.promise')}</VaultPromise>
        <Foot busy={form.busy} onClose={onClose} />
      </form>
    </Dialog>
  );
}
