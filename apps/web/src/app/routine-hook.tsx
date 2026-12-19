import type { RoutineHook } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { Button, Notice } from '../components/ui';
import { CopyField } from '../setup/step-remote';

// The address of a task that other services start, and its key. The key is shown here once, right after it is made.
export function HookDetails({
  path,
  userId,
  admin,
  onKey,
  onBusy,
}: {
  path: string;
  userId: string;
  admin: boolean;
  onKey: () => void;
  // The dialog stays open until the one-time key has arrived.
  onBusy: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const hook = useQuery({
    queryKey: ['routine-hook', userId, path],
    queryFn: () => api<RoutineHook>('GET', `${path}/hook`),
    networkMode: 'always',
  });
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Replace only a key the server says exists. If another tab made one meanwhile, the server refuses a plain Create.
  const make = async (replace: boolean) => {
    if (busy) return;
    setBusy(true);
    onBusy(true);
    setError(null);
    try {
      setKey((await api<{ key: string }>('POST', `${path}/hook/key`, { replace })).key);
      onKey();
    } catch (cause) {
      setError(errorText(cause));
      void hook.refetch();
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };
  if (hook.isPending) return <Loading shape="rows" />;
  if (hook.isError)
    return (
      <Notice tone="error">
        {errorText(hook.error)}
        <Button onClick={() => void hook.refetch()}>{t('chat.tryAgain')}</Button>
      </Notice>
    );
  const { url, reach, hasKey } = hook.data;
  const example = `curl -X POST '${url}' -H 'Authorization: Bearer ${key ?? '<key>'}' -H 'Idempotency-Key: order-1042' -H 'Content-Type: application/json' -d '{"order":"1042"}'`;
  return (
    <div className="stack">
      <div className="stack-8">
        <span className="label">{t('routines.webhook.addressLabel')}</span>
        <CopyField value={url} label={t('routines.webhook.addressLabel')} />
        {reach === 'local' && (
          <Notice>
            {t(admin ? 'routines.webhook.local' : 'routines.webhook.localMember')}{' '}
            {admin && <Link to="/settings/server/remote">{t('routines.webhook.openRemote')}</Link>}
          </Notice>
        )}
      </div>
      <div className="stack-8">
        <span className="label">{t('routines.webhook.keyLabel')}</span>
        {key ? (
          <>
            <CopyField value={key} label={t('routines.webhook.keyLabel')} />
            <Notice>{t('routines.webhook.keyOnce')}</Notice>
          </>
        ) : (
          <p className="supporting">{t(hasKey ? 'routines.webhook.rotateHint' : 'routines.webhook.noKey')}</p>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        {!key && (
          <div className="row">
            <Button
              variant={hasKey ? 'secondary' : 'primary'}
              busy={busy}
              disabled={busy}
              onClick={() => void make(hasKey)}
            >
              <KeyRound size={16} aria-hidden="true" />
              {t(hasKey ? 'routines.webhook.rotate' : 'routines.webhook.create')}
            </Button>
          </div>
        )}
      </div>
      <div className="stack-8">
        <span className="label">{t('routines.webhook.example')}</span>
        <p className="supporting">{t('routines.webhook.exampleHint')}</p>
        <CopyField value={example} label={t('routines.webhook.example')} />
      </div>
    </div>
  );
}
