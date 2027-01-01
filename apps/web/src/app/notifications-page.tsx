import { NOTIFICATION_KINDS, type NotificationKind } from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router';
import { api, errorText } from '../api';
import { Switch } from '../components/ui';
import { SettingsPage } from './settings-pages';
import type { ShellContext } from './shell';

const KEYS = {
  replied: 'replied',
  'needs-you': 'needsYou',
  'couldnt-finish': 'couldntFinish',
  waiting: 'waiting',
  reminder: 'reminder',
  result: 'result',
  ideas: 'ideas',
} as const satisfies Record<NotificationKind, string>;

// Which notifications of Yana Desktop and the phone app the person gets. Each switch applies at once.
export function NotificationsPage() {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ kind: NotificationKind; text: string } | null>(null);
  const off = me.user.notificationsOff;

  const set = async (kind: NotificationKind, on: boolean) => {
    setBusy(true);
    setFailed(null);
    try {
      await api('PUT', '/api/me/notifications', {
        off: on ? off.filter((each) => each !== kind) : [...off, kind],
      });
      await queryClient.invalidateQueries({ queryKey: ['me'] });
    } catch (cause) {
      setFailed({ kind, text: errorText(cause) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsPage
      group="account"
      groupName={t('settings.groups.account')}
      title={t('settings.pages.account.notifications')}
      intro={t('settings.notifications.intro')}
    >
      <section className="stack">
        {NOTIFICATION_KINDS.filter((kind) => kind !== 'ideas' || me.ideas).map((kind) => (
          <div key={kind} className="stack-8">
            <Switch
              label={t(`settings.notifications.${KEYS[kind]}`)}
              description={t(`settings.notifications.${KEYS[kind]}Text`)}
              checked={!off.includes(kind)}
              busy={busy}
              onChange={(on) => void set(kind, on)}
            />
            {failed?.kind === kind && (
              <p className="field-error" role="alert">
                {failed.text}
              </p>
            )}
          </div>
        ))}
      </section>
    </SettingsPage>
  );
}
