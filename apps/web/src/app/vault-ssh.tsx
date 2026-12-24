import {
  type SshInput,
  SshInputSchema,
  type SshItem,
  type SshTest,
  sshProblems,
  type VaultProblems,
} from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Check, FileUp, PlugZap, ShieldCheck } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { MoreOptions } from '../components/more-options';
import { Dialog, TextToggle } from '../components/overlay';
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
        <span className="ssh-public">{item.publicKey}</span>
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
  // The person says that the server lets the key in.
  const [added, setAdded] = useState(false);
  // The button that confirmed the server is gone: the keyboard and a screen reader go on from what took its place.
  const [trusted, setTrusted] = useState(false);
  const ready = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (trusted) ready.current?.focus();
  }, [trusted]);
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
  const unknown = found?.result === 'new' || found?.result === 'changed' ? found.fingerprint : undefined;
  const check = () =>
    run('test', async () => {
      // An identity that waits for a yes stays on the screen meanwhile.
      if (!unknown) setTest(null);
      setTest({ of: item.updatedAt, found: await api<SshTest>('POST', `${path}/${item.id}/test`) });
    });
  const trust = (fingerprint: string) =>
    run('trust', async () => {
      setTrusted(false);
      await api<SshItem>('PUT', `${path}/${item.id}/fingerprint`, { fingerprint });
      await queryClient.invalidateQueries({ queryKey: ['vault', spaceId] });
      setTest(null);
      setTrusted(true);
      void queryClient.invalidateQueries({ queryKey: ['vault-history', item.id] });
    });
  const values = { address: item.address, port: String(item.port), user: item.username };
  const command = letIn(item.publicKey);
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
  const answer = (
    <>
      {failed && <Notice tone="error">{failed}</Notice>}
      {found && !unknown && (
        <Notice tone={found.result === 'ok' ? 'success' : 'error'}>
          <p>{t(`vault.ssh.results.${found.result}`, values)}</p>
        </Notice>
      )}
    </>
  );
  if (unknown && found?.result === 'changed')
    return (
      <section className="stack-8">
        <h2>{t('vault.ssh.connection')}</h2>
        <div className="card stack">
          <Notice tone="warning">
            <p className="label">{t('vault.ssh.results.changed', values)}</p>
            <p>{t('vault.ssh.changedHint')}</p>
          </Notice>
          <Identity value={unknown} />
          {answer}
          <div className="row">
            <Button
              variant="danger"
              busy={busy === 'trust'}
              disabled={busy !== null}
              onClick={() => void trust(unknown)}
            >
              {t('vault.ssh.trustNew')}
            </Button>
            {testButton}
          </div>
          <Compare startOpen />
        </div>
      </section>
    );
  if (item.fingerprint)
    return (
      <section className="stack-8">
        <h2>{t('vault.ssh.connection')}</h2>
        <div className="card stack">
          <div className="ssh-ready">
            <ShieldCheck size={18} aria-hidden="true" />
            <div className="stack-4">
              <p ref={ready} tabIndex={-1} className="label">
                {t('vault.ssh.ready')}
              </p>
              <p className="supporting">{t('vault.ssh.readyHint')}</p>
              <p className="supporting vault-mono ssh-print" dir="ltr">
                {item.fingerprint}
              </p>
            </div>
          </div>
          {answer}
          <div className="row">{testButton}</div>
        </div>
      </section>
    );
  const at = unknown ? 3 : added ? 2 : 1;
  return (
    <section className="stack-8">
      <h2>{t('vault.ssh.connect')}</h2>
      <ol className="card ssh-steps">
        <Step n={1} at={at} title={t('vault.ssh.step1')}>
          {at === 1 ? (
            <>
              <p className="supporting">{t('vault.ssh.step1Hint', values)}</p>
              <Command value={command} />
              <div className="row">
                <Button variant="primary" onClick={() => setAdded(true)}>
                  {t('vault.ssh.next')}
                </Button>
              </div>
            </>
          ) : (
            <Unfold closed={t('vault.ssh.showCommand')} open={t('vault.ssh.hideCommand')}>
              <Command value={command} />
            </Unfold>
          )}
        </Step>
        <Step n={2} at={at} title={t('vault.ssh.step2')}>
          {at === 2 && (
            <>
              <p className="supporting">{t('vault.ssh.step2Hint')}</p>
              {answer}
              <div className="row">{testButton}</div>
            </>
          )}
          {at === 3 && <p className="supporting">{t('vault.ssh.results.new', values)}</p>}
        </Step>
        <Step n={3} at={at} title={t('vault.ssh.step3')}>
          {unknown && (
            <>
              <p className="supporting">{t('vault.ssh.newHint')}</p>
              <Identity value={unknown} />
              {answer}
              <div className="row">
                <Button
                  variant="primary"
                  busy={busy === 'trust'}
                  disabled={busy !== null}
                  onClick={() => void trust(unknown)}
                >
                  {t('vault.ssh.trust')}
                </Button>
                {testButton}
              </div>
              <Compare />
            </>
          )}
        </Step>
      </ol>
    </section>
  );
}

// A step of the connection: done, the one to do now, or a later one. Only the current one shows what to do.
function Step({ n, at, title, children }: { n: number; at: number; title: string; children?: ReactNode }) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  const was = useRef(at);
  // The button that led here is gone: the keyboard and a screen reader go on from the new step.
  useEffect(() => {
    if (was.current !== at && n === at) heading.current?.focus();
    was.current = at;
  }, [n, at]);
  const done = n < at;
  return (
    <li className="ssh-step" aria-current={n === at ? 'step' : undefined}>
      <span className="ssh-step-mark" data-state={done ? 'done' : n === at ? 'now' : undefined} aria-hidden="true">
        {done ? <Check size={16} /> : n}
      </span>
      <div className="stack-8">
        <h3 ref={heading} tabIndex={-1} className="label">
          {title}
          {done && <span className="visually-hidden"> {t('vault.ssh.done')}</span>}
        </h3>
        {children}
      </div>
    </li>
  );
}

function Command({ value }: { value: string }) {
  const { t } = useTranslation();
  return (
    <dl className="ssh-command">
      <Detail label={t('vault.ssh.command')} mono copy={value}>
        {value}
      </Detail>
    </dl>
  );
}

const Identity = ({ value }: { value: string }) => (
  <p className="vault-mono ssh-identity" dir="ltr">
    {value}
  </p>
);

function Compare({ startOpen }: { startOpen?: boolean }) {
  const { t } = useTranslation();
  return (
    <Unfold closed={t('vault.ssh.howToCheck')} open={t('vault.ssh.hideCheck')} startOpen={startOpen}>
      <div className="stack-8">
        <p className="supporting">{t('vault.ssh.compare')}</p>
        <Command value={IDENTITIES} />
      </div>
    </Unfold>
  );
}

function Unfold({
  closed,
  open: opened,
  startOpen = false,
  children,
}: {
  closed: string;
  open: string;
  startOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  const id = useId();
  return (
    <div className="stack-8">
      <TextToggle label={open ? opened : closed} expanded={open} controls={id} onClick={() => setOpen(!open)} />
      <div id={id} hidden={!open}>
        {children}
      </div>
    </div>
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
