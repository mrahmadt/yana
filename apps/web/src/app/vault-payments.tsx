import {
  type AssistantView,
  PAY_CURRENCIES,
  PAY_PERIODS,
  type PayLimit,
  type PayPeriod,
  parseAmount,
  type VaultPayment,
  type VaultPayments,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router';
import { api, errorText } from '../api';
import { AssistantMark } from '../components/kite';
import { Loading } from '../components/loading';
import { ConfirmDialog, Dialog, RowMenu } from '../components/overlay';
import { LoadProblem } from '../components/page-state';
import { Button, Field, Notice } from '../components/ui';
import { formatDate, formatMoney, moneyDecimals } from '../i18n/format';
import type { ShellContext } from './shell';
import { NO_FILL } from './vault-parts';

// The payments of a space's assistants on its vault page: the spending limit and what of it is used, and the latest
// presses that paid.

const pathOf = (spaceId: string) => `/api/spaces/${spaceId}/payments`;
export const usePayments = (spaceId: string) =>
  useQuery({
    queryKey: ['vault-payments', spaceId],
    queryFn: () => api<VaultPayments>('GET', pathOf(spaceId)),
  });

export function Payments({ spaceId, assistants }: { spaceId: string; assistants: AssistantView[] }) {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const [editing, setEditing] = useState(false);
  const query = usePayments(spaceId);
  const data = query.data;
  if (query.isPending) return <Loading shape="rows" />;
  if (!data)
    return (
      <LoadProblem
        error={query.error}
        title={t('vault.payments.loadFailed')}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  return (
    <>
      <section className="stack-8">
        <h2 className="visually-hidden">{t('vault.payments.form.title')}</h2>
        <div className="card pay-limit">
          <Limit limit={data.limit} />
          <Button onClick={() => setEditing(true)}>
            {t(data.limit ? 'vault.payments.change' : 'vault.payments.set')}
          </Button>
        </div>
        <p className="supporting">
          {t(me.user.approvalMode === 'never' ? 'vault.payments.introNever' : 'vault.payments.intro')}
        </p>
      </section>
      <Recent payments={data.payments} assistants={assistants} path={pathOf(spaceId)} spaceId={spaceId} />
      {editing && (
        <LimitForm
          limit={data.limit}
          currency={data.payments.find((one) => one.currency)?.currency ?? ''}
          path={pathOf(spaceId)}
          spaceId={spaceId}
          onClose={() => setEditing(false)}
        />
      )}
    </>
  );
}

function Limit({ limit }: { limit: VaultPayments['limit'] }) {
  const { t } = useTranslation();
  if (!limit)
    return (
      <div className="stack-4">
        <p className="label">{t('vault.payments.none')}</p>
        <p className="supporting">{t('vault.payments.noneHint')}</p>
      </div>
    );
  const each = limit.each !== null ? formatMoney(limit.each, limit.currency) : '';
  if (limit.total === null) return <p className="label">{t('vault.payments.eachTitle', { amount: each })}</p>;
  const next = Date.parse(`${limit.resets}T00:00:00Z`);
  const title =
    limit.period === 'month'
      ? t('vault.payments.spent.month', {
          month: formatDate(new Date(next - 86_400_000), { timeZone: 'UTC', month: 'long' }),
        })
      : t(`vault.payments.spent.${limit.period}`);
  const [used, total] = [formatMoney(limit.used, limit.currency), formatMoney(limit.total, limit.currency)];
  const resets = formatDate(new Date(next), { timeZone: 'UTC', weekday: 'long', month: 'short', day: 'numeric' });
  return (
    <>
      <div className="pay-spent">
        <p className="supporting">{title}</p>
        <p>
          <Trans
            i18nKey="vault.payments.of"
            values={{ used, total }}
            components={{ used: <bdi className="pay-used" />, total: <bdi className="pay-total" /> }}
          />
        </p>
      </div>
      <meter
        className={`note-meter pay-meter ${limit.used >= limit.total * 0.9 ? 'high' : ''}`}
        min={0}
        max={limit.total}
        value={Math.min(limit.used, limit.total)}
        aria-label={title}
        aria-valuetext={t('vault.payments.ofPlain', { used, total })}
      />
      <p className="supporting pay-rule">
        {each && `${t('vault.payments.each', { amount: each })} `}
        {t('vault.payments.resets', { date: resets })}
      </p>
    </>
  );
}

// The payments of each month, newest first, as the server lists them.
function byMonth(payments: VaultPayment[], timeZone: string) {
  const months: { name: string; payments: VaultPayment[] }[] = [];
  const thisYear = formatDate(new Date(), { timeZone, year: 'numeric' });
  for (const one of payments) {
    const year = formatDate(one.at, { timeZone, year: 'numeric' });
    const name = formatDate(one.at, { timeZone, month: 'long', ...(year !== thisYear && { year: 'numeric' }) });
    if (months.at(-1)?.name !== name) months.push({ name, payments: [] });
    months.at(-1)?.payments.push(one);
  }
  return months;
}

function Recent({
  payments,
  assistants,
  path,
  spaceId,
}: {
  payments: VaultPayment[];
  assistants: AssistantView[];
  path: string;
  spaceId: string;
}) {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const queryClient = useQueryClient();
  const timeZone = me.user.timeZone ?? me.serverTimeZone;
  const [removing, setRemoving] = useState<VaultPayment | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    setError(null);
    try {
      await api('DELETE', `${path}/${removing.id}`);
      await queryClient.invalidateQueries({ queryKey: ['vault-payments', spaceId] });
      setRemoving(null);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  const total = (one: VaultPayment) =>
    one.amount !== null && one.currency ? formatMoney(one.amount, one.currency) : one.shown;
  return (
    <>
      {payments.length === 0 && <p className="supporting">{t('vault.payments.empty')}</p>}
      {byMonth(payments, timeZone).map((month) => (
        <section key={month.name} className="stack-8">
          <h2>{month.name}</h2>
          <ul className="card list vault-list">
            {month.payments.map((one) => {
              const assistant = assistants.find((each) => each.name === one.assistant);
              return (
                <li key={one.id} className="pay-row">
                  {assistant ? (
                    <AssistantMark assistant={assistant} size="small" />
                  ) : (
                    <span className="pay-nobody">
                      <Bot size={18} aria-hidden="true" />
                    </span>
                  )}
                  <span className="pay-row-text">
                    <span className="label">
                      <bdi dir="ltr">{one.site}</bdi>
                    </span>
                    <span className="supporting">
                      <Trans
                        i18nKey="vault.payments.by"
                        values={{
                          name: one.assistant ?? t('vault.payments.deleted'),
                          at: formatDate(one.at, {
                            timeZone,
                            month: 'short',
                            day: 'numeric',
                            hour: 'numeric',
                            minute: '2-digit',
                          }),
                        }}
                        components={{ name: <bdi /> }}
                      />
                    </span>
                  </span>
                  <span className={total(one) ? 'label pay-amount' : 'supporting'}>
                    <bdi>{total(one) ?? t('vault.payments.unknown')}</bdi>
                  </span>
                  <RowMenu
                    label={t('vault.payments.more', { site: one.site })}
                    items={[
                      {
                        label: t('vault.payments.remove'),
                        icon: <Trash2 size={16} aria-hidden="true" />,
                        danger: true,
                        onSelect: () => {
                          setError(null);
                          setRemoving(one);
                        },
                      },
                    ]}
                  />
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <ConfirmDialog
        open={removing !== null}
        title={t('vault.payments.removeTitle')}
        body={
          <>
            <p>{t('vault.payments.removeBody')}</p>
            {error && <Notice tone="error">{error}</Notice>}
          </>
        }
        confirmLabel={t('vault.payments.remove')}
        busy={busy}
        onClose={() => setRemoving(null)}
        onConfirm={() => void remove()}
      />
    </>
  );
}

const typed = (thousandths: number | null | undefined) => (thousandths ? String(thousandths / 1000) : '');

function LimitForm({
  limit,
  currency: lastPaid,
  path,
  spaceId,
  onClose,
}: {
  limit: VaultPayments['limit'];
  // Of the latest payment, offered for a first limit.
  currency: string;
  path: string;
  spaceId: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const offered = PAY_CURRENCIES.find((one) => one === lastPaid) ?? '';
  const [currency, setCurrency] = useState<PayLimit['currency'] | ''>(limit?.currency ?? offered);
  const [total, setTotal] = useState(typed(limit?.total));
  const [period, setPeriod] = useState<PayPeriod>(limit?.period ?? 'month');
  const [each, setEach] = useState(typed(limit?.each));
  const [problems, setProblems] = useState<{ currency?: string; total?: string; each?: string }>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const names = new Intl.DisplayNames(i18n.language, { type: 'currency' });

  const change = async (what: 'save' | 'remove', send: () => Promise<unknown>) => {
    setBusy(what);
    setFailed(null);
    try {
      await send();
      await queryClient.invalidateQueries({ queryKey: ['vault-payments', spaceId] });
      onClose();
    } catch (cause) {
      setFailed(errorText(cause));
      setBusy(null);
    }
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    const read = (text: string) =>
      text.trim() ? parseAmount(text, currency ? moneyDecimals(currency) : 3) || NaN : null;
    const [forAll, forOne] = [read(total), read(each)];
    const wrong = {
      ...(!currency && { currency: t('vault.payments.form.currencyMissing') }),
      ...(Number.isNaN(forAll) && { total: t('vault.payments.form.notAmount') }),
      ...(Number.isNaN(forOne) && { each: t('vault.payments.form.notAmount') }),
      ...(forAll === null && forOne === null && { total: t('vault.payments.form.amountMissing') }),
    };
    setProblems(wrong);
    if (!currency || Object.keys(wrong).length) return;
    void change('save', () => api('PUT', `${path}/limit`, { currency, total: forAll, period, each: forOne }));
  };

  return (
    <Dialog open busy={busy !== null} title={t('vault.payments.form.title')} onClose={onClose}>
      <form className="stack vault-form" onSubmit={save} noValidate>
        {failed && <Notice tone="error">{failed}</Notice>}
        <Field label={t('vault.payments.form.currency')} error={problems.currency}>
          {(props) => (
            <select
              {...props}
              className="select"
              value={currency}
              onChange={(event) => {
                setCurrency(event.target.value as PayLimit['currency'] | '');
                setProblems({});
              }}
            >
              <option value="">{t('vault.payments.form.choose')}</option>
              {PAY_CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {code} · {names.of(code)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <div className="vault-two">
          <Field label={t('vault.payments.form.total')} hint={t('vault.payments.form.empty')} error={problems.total}>
            {(props) => (
              <input
                {...NO_FILL}
                {...props}
                className="input"
                inputMode="decimal"
                value={total}
                onChange={(event) => {
                  setTotal(event.target.value);
                  setProblems({});
                }}
              />
            )}
          </Field>
          <Field label={t('vault.payments.form.period')}>
            {(props) => (
              <select
                {...props}
                className="select"
                value={period}
                onChange={(event) => setPeriod(event.target.value as PayPeriod)}
              >
                {PAY_PERIODS.map((one) => (
                  <option key={one} value={one}>
                    {t(`vault.payments.form.periods.${one}`)}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <Field label={t('vault.payments.form.each')} hint={t('vault.payments.form.empty')} error={problems.each}>
          {(props) => (
            <input
              {...NO_FILL}
              {...props}
              className="input"
              inputMode="decimal"
              value={each}
              onChange={(event) => {
                setEach(event.target.value);
                setProblems({});
              }}
            />
          )}
        </Field>
        <p className="supporting">{t('vault.payments.form.rule')}</p>
        {limit && (
          <div>
            <Button
              variant="danger-outline"
              busy={busy === 'remove'}
              disabled={busy !== null}
              onClick={() => void change('remove', () => api('DELETE', `${path}/limit`))}
            >
              <Trash2 size={16} aria-hidden="true" />
              {t('vault.payments.form.remove')}
            </Button>
          </div>
        )}
        <div className="row spread vault-foot">
          <button type="button" className="button quiet" onClick={onClose} disabled={busy !== null}>
            {t('common.cancel')}
          </button>
          <Button type="submit" variant="primary" busy={busy === 'save'} disabled={busy !== null}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
