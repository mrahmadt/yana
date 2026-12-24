import { daysUntil, type SpaceView, type VaultItem, vaultSoonDays } from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert, Clock } from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router';
import { api, errorText } from '../api';
import { Dialog } from '../components/overlay';
import { Button, Notice } from '../components/ui';
import { formatDate } from '../i18n/format';
import type { ShellContext } from './shell';
import { SpaceMark } from './sidebar';

// Expiry dates and copying an item to another space.

// Today in the person's time zone, YYYY-MM-DD.
function useToday() {
  const { me } = useOutletContext<ShellContext>();
  const timeZone = me.user.timeZone ?? me.serverTimeZone;
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(),
  );
}

// A YYYY-MM-DD day in the interface's words; the day itself, whatever the time zone.
export const dayWords = (day: string) => formatDate(`${day}T00:00:00Z`, { timeZone: 'UTC', dateStyle: 'medium' });

export type Mark = { key: string; tone?: 'warning' | 'danger'; icon: ReactNode; words: string };

// The expiry mark: in the list only when it ends soon or ended; on the item's page also a later date.
export function useExpiryMark(item: VaultItem, all: boolean): Mark | null {
  const { t } = useTranslation();
  const today = useToday();
  if (!item.expires) return null;
  const days = daysUntil(item.expires, today);
  const clock = <Clock size={14} aria-hidden="true" />;
  if (days < 0)
    return {
      key: 'ended',
      tone: 'danger',
      icon: <CircleAlert size={14} aria-hidden="true" />,
      words: t('vault.expiry.ended', { date: dayWords(item.expires) }),
    };
  if (days <= vaultSoonDays(item))
    return {
      key: 'soon',
      tone: 'warning',
      icon: clock,
      words:
        days === 0
          ? t('vault.expiry.today')
          : days > 31
            ? t('vault.expiry.on', { date: dayWords(item.expires) })
            : t('vault.expiry.inDays', { count: days }),
    };
  return all ? { key: 'later', icon: clock, words: t('vault.expiry.on', { date: dayWords(item.expires) }) } : null;
}

export function ExpiresField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {t('vault.expiry.label')} <span className="supporting">{t('vault.form.optional')}</span>
      </label>
      <input
        id={id}
        type="date"
        className="input vault-date"
        value={value}
        aria-describedby={`${id}-hint`}
        onChange={(event) => onChange(event.target.value)}
      />
      <p id={`${id}-hint`} className="supporting">
        {t('vault.expiry.hint')}
      </p>
    </div>
  );
}

export function CopyDialog({
  item,
  path,
  spaceId,
  onClose,
  onCopied,
}: {
  item: VaultItem;
  path: string;
  spaceId: string;
  onClose: () => void;
  onCopied: (copy: VaultItem, space: SpaceView) => void;
}) {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const queryClient = useQueryClient();
  const ids = useId();
  const others = me.spaces.filter((space) => space.id !== spaceId);
  const [to, setTo] = useState(others[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const target = others.find((space) => space.id === to);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!target) return;
    setBusy(true);
    setFailed(null);
    try {
      const copy = await api<VaultItem>('POST', `${path}/${item.id}/copy`, { spaceId: target.id });
      await queryClient.invalidateQueries({ queryKey: ['vault', target.id] });
      void queryClient.invalidateQueries({ queryKey: ['vault-history', item.id] });
      onCopied(copy, target);
    } catch (cause) {
      setFailed(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open busy={busy} title={t('vault.copy.title', { title: item.title })} onClose={onClose}>
      {target ? (
        <form className="stack" onSubmit={submit}>
          {failed && <Notice tone="error">{failed}</Notice>}
          <fieldset className="plain-fieldset stack-8">
            <legend className="label">{t('vault.copy.which')}</legend>
            {others.map((space) => (
              <label key={space.id} className="choice vault-space-choice">
                <input type="radio" name={`${ids}-to`} checked={to === space.id} onChange={() => setTo(space.id)} />
                <SpaceMark space={space} />
                <span className="label">
                  <bdi>{space.name}</bdi>
                </span>
              </label>
            ))}
          </fieldset>
          <p className="supporting">
            {item.kind === 'note' ? t('vault.copy.aboutNote') : t('vault.copy.about', { space: target.name })}
            {item.kind === 'card' && item.contactId ? ` ${t('vault.copy.contactStays')}` : ''}
          </p>
          <div className="row spread vault-foot">
            <button type="button" className="button quiet" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </button>
            <Button type="submit" variant="primary" busy={busy}>
              {t('vault.copy.to', { space: target.name })}
            </Button>
          </div>
        </form>
      ) : (
        <div className="stack">
          <p>{t('vault.copy.noOther')}</p>
          <div className="row spread vault-foot">
            <span />
            <Button onClick={onClose}>{t('common.close')}</Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
