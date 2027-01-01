import type { SiteIconSettings } from '@app/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Switch } from '../components/ui';

const API = '/api/settings/site-icons';
const KEY = ['settings', 'site-icons'];

// Whether the server asks Google for the icons of the vaults' websites that do not give one themselves.
export function SiteIconsForServer() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { data } = useQuery({ queryKey: KEY, queryFn: () => api<SiteIconSettings>('GET', API) });
  const turn = useMutation({
    mutationFn: (outside: boolean) => api('PUT', API, { outside }),
    onSuccess: () =>
      Promise.all([client.invalidateQueries({ queryKey: KEY }), client.invalidateQueries({ queryKey: ['vault'] })]),
  });
  if (!data) return null;
  return (
    <section className="stack">
      <h2>{t('settings.server.siteIcons.title')}</h2>
      <Switch
        label={t('settings.server.siteIcons.label')}
        description={t('settings.server.siteIcons.text')}
        checked={data.outside}
        busy={turn.isPending}
        onChange={(on) => turn.mutate(on)}
      />
      {turn.error && (
        <p className="field-error" role="alert">
          {errorText(turn.error)}
        </p>
      )}
    </section>
  );
}
