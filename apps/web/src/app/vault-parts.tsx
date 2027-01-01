import { type CardBrand, httpSites, type VaultItem, type VaultUnlock, type VaultValue } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Contact,
  Copy,
  CreditCard,
  ExternalLink,
  Eye,
  EyeOff,
  IdCard,
  KeyRound,
  Lock,
  LockOpen,
  LogIn,
  Server,
  SquareTerminal,
  StickyNote,
} from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ApiError, api, errorText } from '../api';
import { copyText } from '../chat/clipboard';
import { CARD_LOGOS } from '../components/card-logos';
import { Dialog } from '../components/overlay';
import { Button, Notice } from '../components/ui';
import { withoutMarks } from '../i18n/format';

// The parts of the vault's item pages and forms that every kind uses.

// Every vault field: the browser's and the password managers' filling stays out.
export const NO_FILL = {
  autoComplete: 'off',
  'data-1p-ignore': true,
  'data-lpignore': 'true',
  'data-bwignore': true,
  'data-form-type': 'other',
} as const;

export const KIND_ICON = {
  login: LogIn,
  apiKey: KeyRound,
  ssh: Server,
  card: CreditCard,
  document: IdCard,
  contact: Contact,
  variable: SquareTerminal,
  note: StickyNote,
} as const;

export function KindTile({ kind }: { kind: VaultItem['kind'] }) {
  const Icon = KIND_ICON[kind];
  return (
    <span className="vault-icon" data-kind={kind}>
      <Icon size={18} className={kind === 'login' ? 'flip-rtl' : undefined} aria-hidden="true" />
    </span>
  );
}

// A payment card's tile: the logo of its type, or the usual icon when the type is not known.
export function CardTile({ brand }: { brand: CardBrand }) {
  const { t } = useTranslation();
  if (brand === 'other') return <KindTile kind="card" />;
  return (
    <span className="vault-icon card-logo">
      <img src={CARD_LOGOS[brand]} alt={t(`vault.card.brands.${brand}`)} />
    </span>
  );
}

// A saved item's tile: a card's logo, a website's icon when Yana found one, else its kind's.
export function ItemTile({ item, path }: { item: VaultItem; path: string }) {
  const [failed, setFailed] = useState<string>();
  if (item.kind === 'card') return <CardTile brand={item.brand} />;
  if (!item.icon || failed === item.icon) return <KindTile kind={item.kind} />;
  return (
    <span className="vault-icon site">
      <img src={`${path}/${item.id}/icon?v=${item.icon}`} alt="" loading="lazy" onError={() => setFailed(item.icon)} />
    </span>
  );
}

// An item's name: as typed, and until then the one that its other fields suggest, such as a login's website.
export function useName(item: { title: string } | null, suggested: string) {
  const [typed, setTyped] = useState(item?.title ?? null);
  return { shown: typed ?? suggested, saved: typed?.trim() || suggested, set: setTyped };
}
export const siteName = (address: string) => URL.parse(address)?.hostname.replace(/^www\./, '') ?? '';

// What the assistants can do with the item and what they never see.
export function VaultPromise({ open = false, children }: { open?: boolean; children: ReactNode }) {
  const Icon = open ? Eye : Lock;
  return (
    <p className="supporting vault-promise">
      <Icon size={16} aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

// Shows the problems at once, so that the first field with one, as they stand in the form, can take the focus even
// under More options.
export function showProblems(form: EventTarget, show: () => void) {
  flushSync(show);
  (form as HTMLElement).querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
}

// The warning before a login of a device on the person's network is saved without https: once for each such address, and
// not for one that is `saved` already. The first Save shows it, the next one goes on.
export function useHttpWarning(login: { address: string; more?: string[] }, saved: string[] = []) {
  const sites = httpSites(login)
    .filter((site) => !saved.includes(site))
    .join(' ');
  const [warned, setWarned] = useState('');
  const shown = sites !== '' && warned === sites;
  return { shown, accepted: shown || sites === '', warn: () => setWarned(sites) };
}
export function HttpWarning() {
  const { t } = useTranslation();
  // On a phone it would open under the form's foot.
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => place.current?.scrollIntoView({ block: 'center' }), []);
  return (
    <div ref={place}>
      <Notice tone="warning">
        <p>
          <strong>{t('vault.unencrypted.title')}</strong>
        </p>
        <p>{t('vault.unencrypted.body')}</p>
      </Notice>
    </div>
  );
}

// A value in the open; `copy` adds a Copy button, which needs no Confirm it's you.
export function Detail({
  label,
  mono,
  copy,
  link,
  children,
}: {
  label: string;
  mono?: boolean;
  copy?: string;
  // A website, opened in a new tab.
  link?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [said, setSaid] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  return (
    <div className="vault-field">
      <dt className="label">{label}</dt>
      <dd>
        <span className={`vault-value${mono ? ' vault-mono' : ''}`} dir="auto">
          {children}
        </span>
        {(copy !== undefined || link) && (
          <span className="vault-actions">
            {link && (
              <a
                className="icon-button"
                href={link}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t('vault.openSite', { what: label })}
                title={t('vault.openSite', { what: label })}
              >
                <ExternalLink size={18} aria-hidden="true" />
              </a>
            )}
            {copy !== undefined && (
              <button
                type="button"
                className="icon-button"
                aria-label={t('vault.copyValue', { what: label })}
                title={t('vault.copyValue', { what: label })}
                onClick={async () =>
                  setSaid(
                    (await copyText(copy))
                      ? { tone: 'success', text: t('vault.copied', { label }) }
                      : { tone: 'error', text: t('vault.copyFailed') },
                  )
                }
              >
                <Copy size={18} aria-hidden="true" />
              </button>
            )}
          </span>
        )}
      </dd>
      {said && (
        <dd className="vault-said">
          <Notice tone={said.tone}>
            <p>{said.text}</p>
          </Notice>
        </dd>
      )}
    </div>
  );
}

// Confirm it's you: the session's window in which values can be shown and copied, counted down each second.
export function useVaultLock() {
  const queryClient = useQueryClient();
  const state = useQuery({
    queryKey: ['vault-unlock'],
    queryFn: () => api<VaultUnlock>('GET', '/api/vault/unlock'),
    staleTime: 30_000,
  });
  const until = state.data?.until ? Date.parse(state.data.until) : 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [until]);
  const set = (unlock: VaultUnlock) => queryClient.setQueryData(['vault-unlock'], unlock);
  return {
    open: until > now,
    left: Math.max(0, until - now),
    set,
    lock: async () => {
      set({ until: null });
      await api('DELETE', '/api/vault/unlock').catch(() => undefined);
    },
  };
}

const minutesLeft = (ms: number) => {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

export function Unlocked() {
  const { t } = useTranslation();
  const lock = useVaultLock();
  if (!lock.open) return null;
  return (
    <div className="notice success vault-unlocked" role="status">
      <LockOpen size={18} aria-hidden="true" />
      <div className="row spread">
        <p>
          {t('vault.unlock.left')}{' '}
          <span className="vault-mono" aria-hidden="true">
            {minutesLeft(lock.left)}
          </span>
        </p>
        <Button onClick={() => void lock.lock()}>
          <Lock size={16} aria-hidden="true" />
          {t('vault.unlock.lockNow')}
        </Button>
      </div>
    </div>
  );
}

// A saved value: masked until shown; Show and Copy ask Confirm it's you first, unless its window is open.
export function SecretDetail({
  label,
  what,
  mask,
  maskInWords = false,
  item,
  path,
  field,
  text = false,
  words,
}: {
  label: string;
  // The value's name inside a sentence: "the key", "the password".
  what: string;
  // What stands for the hidden value.
  mask: string;
  // The mask is words, such as "8 codes", not dots: shown in the text font.
  maskInWords?: boolean;
  item: VaultItem;
  path: string;
  // A login's hidden field; without it, the item's own value.
  field?: string;
  // Words, such as a note's, rather than a code: shown in the text font.
  text?: boolean;
  // How the value is shown and copied, such as a day in words. Without it, the value is copied exactly as saved.
  words?: (value: string) => string;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const lock = useVaultLock();
  const [shown, setShown] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'show' | 'copy' | null>(null);
  const [said, setSaid] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const open = lock.open;
  // When the window ends, a shown value hides; and when the item is saved, as its value may have changed.
  useEffect(() => {
    if (!open) setShown(null);
  }, [open]);
  const saved = item.updatedAt;
  useEffect(() => {
    if (saved) setShown(null);
  }, [saved]);

  const run = async (purpose: 'show' | 'copy') => {
    setBusy(true);
    setSaid(null);
    try {
      const { value } = await api<VaultValue>('POST', `${path}/${item.id}/value`, {
        for: purpose,
        ...(field && { field }),
      });
      void queryClient.invalidateQueries({ queryKey: ['vault-history', item.id] });
      if (purpose === 'show') setShown(words?.(value) ?? value);
      else
        setSaid(
          (await copyText(words ? withoutMarks(words(value)) : value))
            ? { tone: 'success', text: t('vault.copied', { label }) }
            : { tone: 'error', text: t('vault.copyFailed') },
        );
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 403) {
        lock.set({ until: null });
        setConfirming(purpose);
      } else setSaid({ tone: 'error', text: errorText(cause) });
    } finally {
      setBusy(false);
    }
  };
  const ask = (purpose: 'show' | 'copy') => (open ? void run(purpose) : setConfirming(purpose));
  const hideLabel = t('vault.hideValue', { what });
  const showLabel = t('vault.showValue', { what });

  return (
    <div className="vault-field">
      <dt className="label">{label}</dt>
      <dd>
        <span
          className={`vault-value${text || (maskInWords && shown === null) ? '' : ' vault-mono'}${shown === null ? ' masked' : ''}`}
          dir="auto"
        >
          {shown ?? mask}
        </span>
        <span className="vault-actions">
          <button
            type="button"
            className="icon-button"
            aria-label={shown === null ? showLabel : hideLabel}
            title={shown === null ? showLabel : hideLabel}
            disabled={busy}
            onClick={() => (shown === null ? ask('show') : setShown(null))}
          >
            {shown === null ? <Eye size={18} aria-hidden="true" /> : <EyeOff size={18} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={t('vault.copyValue', { what })}
            title={t('vault.copyValue', { what })}
            disabled={busy}
            onClick={() => ask('copy')}
          >
            <Copy size={18} aria-hidden="true" />
          </button>
        </span>
      </dd>
      {said && (
        <dd className="vault-said">
          <Notice tone={said.tone}>
            <p>{said.text}</p>
          </Notice>
        </dd>
      )}
      {confirming && (
        <ConfirmItsYou
          onClose={() => setConfirming(null)}
          onConfirmed={() => {
            const purpose = confirming;
            setConfirming(null);
            void run(purpose);
          }}
        />
      )}
    </div>
  );
}

export function ConfirmItsYou({ onClose, onConfirmed }: { onClose: () => void; onConfirmed: () => void }) {
  const { t } = useTranslation();
  const lock = useVaultLock();
  const ids = useId();
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    if (!password) {
      setProblem(t('vault.unlock.missing'));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      lock.set(await api<VaultUnlock>('POST', '/api/vault/unlock', { password }));
      onConfirmed();
    } catch (cause) {
      setPassword('');
      setProblem(
        cause instanceof ApiError && cause.status === 400
          ? t('vault.unlock.wrong')
          : cause instanceof ApiError && cause.status === 429
            ? t('vault.unlock.wait')
            : errorText(cause),
      );
      document.getElementById(`${ids}-password`)?.focus();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open busy={busy} title={t('vault.unlock.title')} onClose={onClose}>
      <form className="stack" onSubmit={confirm} noValidate>
        <p>{t('vault.unlock.text')}</p>
        <div className="field">
          <label className="label" htmlFor={`${ids}-password`}>
            {t('vault.unlock.password')}
          </label>
          <input
            id={`${ids}-password`}
            className="input"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${ids}-error` : undefined}
            onChange={(event) => setPassword(event.target.value)}
          />
          {problem && (
            <p id={`${ids}-error`} className="field-error">
              {problem}
            </p>
          )}
        </div>
        <div className="row spread vault-foot">
          <button type="button" className="button quiet" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <Button type="submit" variant="primary" busy={busy}>
            {t('vault.unlock.confirm')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
