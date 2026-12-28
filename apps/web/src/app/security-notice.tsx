import type { Language, SecurityNoticeView } from '@app/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { api, errorText } from '../api';
import { Button, Notice } from '../components/ui';
import { cornerCard } from './corner-card';

const API = '/api/settings/updates/notice';
export const securityNotice = ['security-notice'];

// For admins, above every page: a security problem that a newer version of Yana solves. The words come from Yana Cloud
// and stay plain text, so the only way that they lead anywhere is this page's own link to Updates.
export function SecurityNotice({ userId }: { userId: string }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const { pathname } = useLocation();
  const key = [...securityNotice, userId];
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => api<{ notice: SecurityNoticeView | null }>('GET', API),
    refetchInterval: 600_000,
    refetchOnWindowFocus: true,
  });
  const later = useMutation({
    mutationFn: (id: string) => api('POST', `${API}/later`, { id }),
    onSuccess: async () => {
      // An answer from before would bring the notice back.
      await client.cancelQueries({ queryKey: key });
      document.getElementById('main')?.focus();
      client.setQueryData(key, { notice: null });
      void client.invalidateQueries({ queryKey: cornerCard });
    },
  });
  const notice = data?.notice;
  if (!notice) return null;
  return (
    <Notice tone="error">
      <p className="label">{t('cards.security')}</p>
      <p>{notice.message[i18n.language as Language] ?? notice.message.en}</p>
      <p className="supporting">
        {t('cards.securityVersions', { installed: notice.installed, fixedIn: notice.fixedIn })}
      </p>
      <div className="row">
        {!pathname.startsWith('/settings/server/updates') && (
          <Link className="button primary" to="/settings/server/updates">
            {t('cards.securityUpdate')}
          </Link>
        )}
        <Button busy={later.isPending} onClick={() => later.mutate(notice.id)}>
          {t('cards.securityLater')}
        </Button>
      </div>
      {later.error && <p className="field-error">{errorText(later.error)}</p>}
    </Notice>
  );
}
