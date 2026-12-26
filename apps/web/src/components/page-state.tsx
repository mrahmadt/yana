import { CloudOff, type LucideIcon, SearchX } from 'lucide-react';
import { type ReactNode, useEffect, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ApiError, errorText } from '../api';
import { lastChat } from '../phone/start';
import { Button } from './ui';

// In place of a page's content when there is none to show: what is so, one line about it, and what to do next.
export function PageState({
  icon: Icon,
  tone,
  title,
  text,
  whole = false,
  alert = false,
  children,
}: {
  icon: LucideIcon;
  tone?: 'warning';
  title: ReactNode;
  text?: ReactNode;
  // The page shows nothing else, so the title is the page's own.
  whole?: boolean;
  alert?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  const Title = whole ? 'h1' : 'h2';
  return (
    <section className={`page-state ${whole ? 'whole' : ''}`} aria-labelledby={id} role={alert ? 'alert' : undefined}>
      <span className="page-state-icon" data-tone={tone}>
        <Icon size={24} aria-hidden="true" />
      </span>
      <Title id={id}>{title}</Title>
      {text && <p className="supporting">{text}</p>}
      {children && <div className="row page-state-actions">{children}</div>}
    </section>
  );
}

// Something the address names is not there, or not the person's.
export function Gone({ title, text, whole = true }: { title: ReactNode; text?: ReactNode; whole?: boolean }) {
  const { t } = useTranslation();
  // The phone app does not start on it again.
  useEffect(() => lastChat.forget(location.pathname), []);
  return (
    <PageState icon={SearchX} title={title} text={text ?? t('pageState.gone')} whole={whole}>
      <Link className="button primary" to="/">
        {t('pageState.home')}
      </Link>
    </PageState>
  );
}

export const isGone = (error: unknown) => error instanceof ApiError && (error.status === 404 || error.status === 403);

// A page's content could not be read. `gone`: the title when the server says that it does not exist.
export function LoadProblem({
  error,
  title,
  gone,
  whole = false,
  busy,
  onRetry,
}: {
  error: unknown;
  title?: ReactNode;
  gone?: ReactNode;
  whole?: boolean;
  busy?: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  if (gone && (!error || isGone(error))) return <Gone title={gone} whole={whole} />;
  return (
    <PageState
      icon={CloudOff}
      tone="warning"
      title={title ?? t('pageState.loadFailed')}
      text={errorText(error)}
      whole={whole}
      alert
    >
      <Button variant="primary" busy={busy} onClick={onRetry}>
        {t('pageState.tryAgain')}
      </Button>
    </PageState>
  );
}

// An address that Yana does not have.
export function NotFoundPage() {
  const { t } = useTranslation();
  return <Gone title={t('pageState.notFound')} text={t('pageState.notFoundText')} />;
}
