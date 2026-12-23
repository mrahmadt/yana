import { type AlwaysAllowed, APPROVAL_MODES, type ApprovalMode, type ApprovalsView } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Plug } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { ConfirmDialog } from '../components/overlay';
import { Button, Notice } from '../components/ui';
import { SettingsPage, useSaved } from './settings-pages';

const PATH = '/api/me/approvals';

// When the person's assistants ask before they act, and what they always allowed.
export function ApprovalsPage() {
  const { t } = useTranslation();
  const query = useQuery({ queryKey: ['approvals'], queryFn: () => api<ApprovalsView>('GET', PATH) });
  return (
    <SettingsPage
      group="account"
      groupName={t('settings.groups.account')}
      title={t('approvals.title')}
      intro={t('approvals.intro')}
    >
      {query.isPending ? (
        <Loading shape="rows" page />
      ) : !query.data ? (
        <Notice tone="error">
          <p>{t('approvals.loadFailed')}</p>
          <div>
            <Button busy={query.isFetching} onClick={() => void query.refetch()}>
              {t('approvals.tryAgain')}
            </Button>
          </div>
        </Notice>
      ) : (
        <>
          <Mode mode={query.data.mode} check={query.data.check} />
          <Always always={query.data.always} mode={query.data.mode} />
        </>
      )}
    </SettingsPage>
  );
}

function Mode({ mode, check }: { mode: ApprovalMode; check: string | null }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const name = useId();
  const saved = useSaved();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<ApprovalMode | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const save = async (next: ApprovalMode) => {
    setBusy(next);
    setFailed(null);
    try {
      await api('PUT', PATH, { mode: next });
      await queryClient.invalidateQueries({ queryKey: ['approvals'] });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
      saved.show();
    } catch (cause) {
      setFailed(errorText(cause));
    } finally {
      setBusy(null);
      setConfirming(false);
    }
  };
  return (
    <section className="stack">
      {failed && <Notice tone="error">{failed}</Notice>}
      {saved.notice}
      {mode === 'auto' && !check && (
        <Notice tone="warning">
          <p>{t('approvals.checkGone')}</p>
        </Notice>
      )}
      <fieldset className="plain-fieldset stack-8" disabled={busy !== null}>
        <legend>
          <h2>{t('approvals.when')}</h2>
        </legend>
        {APPROVAL_MODES.map((one) => (
          <label key={one} className={`choice${one === 'auto' && !check ? ' disabled' : ''}`}>
            <input
              disabled={one === 'auto' && !check}
              type="radio"
              name={name}
              checked={(busy ?? mode) === one}
              onChange={() => (one === 'never' ? setConfirming(true) : void save(one))}
            />
            <span className="tight">
              <span className="label">{t(`approvals.modes.${one}.name`)}</span>
              <span className="supporting">{t(`approvals.modes.${one}.text`)}</span>
              {one === 'auto' && (
                <span className="supporting">
                  {check ? t('approvals.check', { model: check }) : t('approvals.noCheck')}
                </span>
              )}
            </span>
          </label>
        ))}
      </fieldset>
      <div className="stack-8">
        <h3 className="label">{t('approvals.anyway.title')}</h3>
        <ul className="stack-8 vault-protects-list supporting">
          <li>{t('approvals.anyway.person')}</li>
          <li>{t('approvals.anyway.blocked')}</li>
          <li>{t('approvals.anyway.routines')}</li>
        </ul>
      </div>
      <ConfirmDialog
        open={confirming}
        title={t('approvals.confirm.title')}
        body={
          <>
            <p>{t('approvals.confirm.what')}</p>
            <p>{t('approvals.confirm.risk')}</p>
            <p>{t('approvals.confirm.paying')}</p>
            <p>{t('approvals.confirm.routines')}</p>
          </>
        }
        confirmLabel={t('approvals.confirm.yes')}
        cancelLabel={t('approvals.confirm.no')}
        busy={busy !== null}
        onConfirm={() => void save('never')}
        onClose={() => setConfirming(false)}
      />
    </section>
  );
}

const keyOf = (one: AlwaysAllowed) =>
  one.kind === 'tool' ? `${one.toolId}/${one.accountId}` : `${one.itemId}/${one.assistantId}/${one.use}`;

// Everything always allowed, each with where it is and Ask again.
function Always({ always, mode }: { always: AlwaysAllowed[]; mode: ApprovalMode }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const askAgain = async (one: AlwaysAllowed) => {
    setBusy(keyOf(one));
    setFailed(null);
    try {
      if (one.kind === 'tool')
        await api('PUT', `/api/plugins/${one.pluginId}/tools/${one.toolId}`, { rule: 'ask', accountId: one.accountId });
      else await api('DELETE', `/api/spaces/${one.spaceId}/vault/${one.itemId}/always/${one.assistantId}/${one.use}`);
      await queryClient.invalidateQueries({ queryKey: ['approvals'] });
      void queryClient.invalidateQueries({ queryKey: one.kind === 'tool' ? ['plugins'] : ['vault', one.spaceId] });
    } catch (cause) {
      setFailed(errorText(cause));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="stack-8">
      <h2>{t('approvals.always.title')}</h2>
      <p className="supporting">{t(mode === 'never' ? 'approvals.always.waiting' : 'approvals.always.text')}</p>
      {failed && <Notice tone="error">{failed}</Notice>}
      {always.length === 0 ? (
        <p>{t('approvals.always.none')}</p>
      ) : (
        <ul className="list">
          {always.map((one) => {
            const Icon = one.kind === 'tool' ? Plug : KeyRound;
            const title = one.kind === 'tool' ? one.tool : one.title;
            const detail =
              one.kind === 'tool'
                ? one.account
                  ? t('approvals.always.toolOn', { plugin: one.plugin, account: one.account })
                  : t('approvals.always.tool', { plugin: one.plugin })
                : t('approvals.always.item', {
                    name: one.assistant,
                    use: t(`approvals.always.uses.${one.use}`),
                    space: one.space,
                  });
            return (
              <li key={keyOf(one)}>
                <Icon size={18} aria-hidden="true" />
                <span className="tight vault-always-text">
                  <Link
                    className="label"
                    dir="auto"
                    to={
                      one.kind === 'tool'
                        ? `/plugins/${one.pluginId}`
                        : `/settings/space/${one.spaceId}/vault/${one.itemId}`
                    }
                  >
                    {title}
                  </Link>
                  <span className="supporting">{detail}</span>
                </span>
                <Button
                  busy={busy === keyOf(one)}
                  disabled={busy !== null}
                  aria-label={t('approvals.always.askAgainFor', { title, detail })}
                  onClick={() => void askAgain(one)}
                >
                  {t('vault.always.askAgain')}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// Beside a setting that says when assistants ask, while Auto or Never ask is on: it does not count now. A payment card
// always asks in Auto.
export function ModeNote({ mode, card = false }: { mode: ApprovalMode; card?: boolean }) {
  const { t } = useTranslation();
  if (mode === 'ask' || (mode === 'auto' && card)) return null;
  return (
    <p className="supporting">
      {t(mode === 'auto' ? 'approvals.noteAuto' : card ? 'approvals.noteCard' : 'approvals.note')}{' '}
      <Link to="/settings/account/approvals">{t('approvals.noteLink')}</Link>
    </p>
  );
}
