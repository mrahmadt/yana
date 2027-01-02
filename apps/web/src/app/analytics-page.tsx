import type { AnalyticsView } from '@app/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { LoadProblem } from '../components/page-state';
import { Notice, Switch } from '../components/ui';
import { formatDate } from '../i18n/format';
import { SettingsPage } from './settings-pages';

const API = '/api/settings/analytics';
const KEY = ['settings', 'analytics'];
const SENT = ['server', 'counts', 'names', 'features', 'calls', 'ideas'] as const;

// Anonymous analytics: the switch, and exactly what is sent.
export function AnalyticsPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const view = useQuery({ queryKey: KEY, queryFn: () => api<AnalyticsView>('GET', API) });
  const turn = useMutation({
    mutationFn: (on: boolean) => api('PUT', API, { on }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });
  const { data } = view;
  return (
    <SettingsPage
      group="server"
      groupName={t('settings.groups.server')}
      title={t('settings.pages.server.analytics')}
      intro={t('settings.analytics.intro')}
    >
      {!data && view.isError ? (
        <LoadProblem error={view.error} busy={view.isFetching} onRetry={() => void view.refetch()} />
      ) : !data ? (
        <Loading label={t('settings.analytics.loading')} page />
      ) : (
        <>
          {turn.error && <Notice tone="error">{errorText(turn.error)}</Notice>}
          <section className="stack-8">
            <Switch
              label={t('settings.analytics.send')}
              description={t('settings.analytics.sendText')}
              checked={data.on}
              busy={turn.isPending}
              onChange={(on) => turn.mutate(on)}
            />
            <p className="supporting">
              {data.sentMonth
                ? t('settings.analytics.sent', {
                    month: formatDate(new Date(`${data.sentMonth}-01T00:00:00Z`), {
                      month: 'long',
                      year: 'numeric',
                      timeZone: 'UTC',
                    }),
                  })
                : t('settings.analytics.neverSent')}
            </p>
          </section>
          <section className="stack-8">
            <h2>{t('settings.analytics.what.title')}</h2>
            <ul className="sent-list">
              {SENT.map((item) => (
                <li key={item}>{t(`settings.analytics.what.${item}`)}</li>
              ))}
            </ul>
            <p>{t('settings.analytics.what.country')}</p>
            <p>{t('settings.analytics.what.never')}</p>
          </section>
          <section className="stack-8">
            <h2 id="analytics-report">{t('settings.analytics.report')}</h2>
            <pre className="command-box report-box" dir="ltr">
              {JSON.stringify(data.report, null, 2)}
            </pre>
          </section>
        </>
      )}
    </SettingsPage>
  );
}
