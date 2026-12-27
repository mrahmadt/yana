import {
  type DebugReport,
  debugReportText,
  REPOSITORY_PUBLIC,
  REPOSITORY_URL,
  type ReportDevice,
} from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowUpRight, Copy } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api } from '../api';
import { copyText } from '../chat/clipboard';
import { Loading } from '../components/loading';
import { LoadProblem } from '../components/page-state';
import { Button, Notice } from '../components/ui';
import { reportDevice } from './report-device';
import { SettingsPage } from './settings-pages';

// The report exactly as it is copied. The admin pastes it into the issue: it is never put in the issue's address, which
// GitHub and the browser's history keep. `repositoryPublic`: the button to open an issue waits for the public repository.
export function Report({
  report,
  device,
  repositoryPublic = REPOSITORY_PUBLIC,
}: {
  report: DebugReport;
  device: ReportDevice;
  repositoryPublic?: boolean;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<boolean | null>(null);
  const text = debugReportText(report, device);
  return (
    <>
      <Notice tone="warning">{t('about.reportPublic')}</Notice>
      <div className="row">
        <Button variant="primary" onClick={async () => setCopied(await copyText(text))}>
          <Copy size={16} aria-hidden="true" />
          {t('about.reportCopy')}
        </Button>
        {repositoryPublic && (
          <a
            className="button secondary"
            href={`${REPOSITORY_URL}/issues/new?template=bug.yml`}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('about.reportIssue')}
            <ArrowUpRight size={16} aria-hidden="true" />
          </a>
        )}
        <span className="supporting" role="status">
          {copied === true && t('about.reportCopied')}
          {copied === false && t('about.reportCopyFailed')}
        </span>
      </div>
      <pre className="card code debug-report" lang="en">
        {text}
      </pre>
    </>
  );
}

export function ReportPage() {
  const { t } = useTranslation();
  // Made once for each visit: it does not change while the admin reads it.
  const query = useQuery({
    queryKey: ['settings', 'about', 'report'],
    queryFn: () => api<DebugReport>('GET', '/api/settings/about/report'),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  return (
    <SettingsPage
      group="server"
      groupName={t('settings.groups.server')}
      title={t('about.report')}
      intro={t('about.reportIntro')}
      back={
        <Link
          to="/settings/server/about"
          className="icon-button"
          aria-label={t('about.reportBack')}
          title={t('about.reportBack')}
        >
          <ArrowLeft size={18} className="flip-rtl" aria-hidden="true" />
        </Link>
      }
    >
      {query.data ? (
        <Report report={query.data} device={reportDevice()} />
      ) : query.error ? (
        <LoadProblem error={query.error} busy={query.isFetching} onRetry={() => void query.refetch()} />
      ) : (
        <Loading label={t('about.reportLoading')} page />
      )}
    </SettingsPage>
  );
}
