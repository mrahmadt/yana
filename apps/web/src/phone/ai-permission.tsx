import type { Me } from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { ConfirmDialog } from '../components/overlay';
import { Notice, Switch } from '../components/ui';
import { formatList } from '../i18n/format';
import { OutLink } from '../i18n/links';
import { setAiAsk } from './ai-ask';
import { usePhone } from './bridge';

// The companies that the person has not allowed yet: a new one is asked about, the others are not again.
export const notAllowed = ({ companies, allowed }: Me['ai']) => companies.filter((name) => !allowed.includes(name));

// The answer shows at once, before the account is read again.
function useAllow(me: Me) {
  const client = useQueryClient();
  return async (companies: string[]) => {
    await api('PUT', '/api/me/ai-allowed', { companies });
    client.setQueryData<Me>(['me', me.user.id], (old) => old && { ...old, ai: { ...old.ai, allowed: companies } });
    void client.invalidateQueries({ queryKey: ['me'] });
  };
}

// In the phone app: asks once, before the first thing the person sends to an outside AI company.
export function AiPermission({ me }: { me: Me }) {
  return usePhone() ? <Question me={me} /> : null;
}

function Question({ me }: { me: Me }) {
  const { t } = useTranslation();
  const allow = useAllow(me);
  // Those who wait for the answer, such as three files at once.
  const waiting = useRef<((allowed: boolean) => void)[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needed = notAllowed(me.ai).length > 0;

  // The admin may have added a company while the app was away.
  const client = useQueryClient();
  useEffect(() => {
    const seen = () => {
      if (document.visibilityState === 'visible') void client.invalidateQueries({ queryKey: ['me'] });
    };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [client]);

  useEffect(() => {
    if (!needed) return;
    setAiAsk(
      () =>
        new Promise((resolve) => {
          waiting.current.push(resolve);
          setOpen(true);
        }),
    );
    return () => setAiAsk(null);
  }, [needed]);

  const answer = async (allowed: boolean) => {
    if (busy) return;
    setError(null);
    if (allowed) {
      setBusy(true);
      try {
        await allow(me.ai.companies);
      } catch (cause) {
        return setError(errorText(cause));
      } finally {
        setBusy(false);
      }
    }
    setOpen(false);
    for (const resolve of waiting.current.splice(0)) resolve(allowed);
  };

  return (
    <ConfirmDialog
      open={open}
      title={t('mobile.ai.title')}
      body={
        <>
          <p>{t('mobile.ai.text', { companies: formatList(me.ai.companies) })}</p>
          <p className="supporting">{t('mobile.ai.later')}</p>
          <p className="supporting">
            <OutLink href="https://yana-assistants.com/privacy">{t('settings.phone.privacy')}</OutLink>
          </p>
          {error && <Notice tone="error">{error}</Notice>}
        </>
      }
      variant="primary"
      confirmLabel={t('mobile.ai.allow')}
      cancelLabel={t('mobile.ai.refuse')}
      busy={busy}
      onConfirm={() => void answer(true)}
      onClose={() => void answer(false)}
    />
  );
}

// In Settings, Mobile app: the same answer, to give or take back.
export function AiPermissionChoice({ me }: { me: Me }) {
  const { t } = useTranslation();
  const allow = useAllow(me);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (me.ai.companies.length === 0) return null;

  const change = async (on: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await allow(on ? me.ai.companies : []);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="stack" aria-label={t('mobile.ai.setting')}>
      <Switch
        label={t('mobile.ai.setting')}
        description={t('mobile.ai.settingText', { companies: formatList(me.ai.companies) })}
        checked={notAllowed(me.ai).length === 0}
        busy={busy}
        onChange={(on) => void change(on)}
      />
      {error && <Notice tone="error">{error}</Notice>}
    </section>
  );
}
