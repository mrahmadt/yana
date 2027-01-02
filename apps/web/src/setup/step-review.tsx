import type { SetupProgress } from '@app/contracts';
import { type Ref, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { AssistantMark, Kite } from '../components/kite';
import { Loading } from '../components/loading';
import { LoadProblem } from '../components/page-state';
import { Button, Notice } from '../components/ui';
import { formatList } from '../i18n/format';
import { useFirstAssistant } from './first-assistant';

// What can wait, and is in Settings too.
const CAN_WAIT = ['server', 'memory', 'search', 'remote'] as const;

// The kites that fly beside the assistant's own.
const BESIDE = ['delta-meadow', 'round-saffron', 'sled-rose'];

// The last page: the first assistant is made, and the chat is one press away. Without an AI it cannot answer yet, so the
// page leads to that step instead.
export function ReviewStep({
  progress,
  heading,
  onNext,
  onConnectAi,
}: {
  progress: SetupProgress;
  heading?: Ref<HTMLHeadingElement>;
  onNext: () => void;
  onConnectAi: () => void;
}) {
  const { t } = useTranslation();
  const assistant = useFirstAssistant();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const finish = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('POST', '/api/setup/finish');
      onNext();
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };

  if (assistant.isPending) return <Loading label={t('setup.page.loading')} page />;
  if (!assistant.data)
    return (
      <LoadProblem error={assistant.error} whole busy={assistant.isFetching} onRetry={() => void assistant.refetch()} />
    );

  const ai = progress.steps.ai === 'done';
  const { name, kite } = assistant.data;
  const left = CAN_WAIT.filter((step) => progress.steps[step] !== 'done');
  const [first, second] = BESIDE.filter((other) => other !== kite);
  return (
    <main className="setup-end stack-24">
      <div className="setup-end-kites" aria-hidden="true">
        {first && <Kite kite={first} size="large" />}
        <AssistantMark assistant={{ ...assistant.data, newest: null }} size="large" />
        {second && <Kite kite={second} size="large" />}
      </div>
      <div className="stack-8">
        <h1 ref={heading} tabIndex={-1}>
          {t(ai ? 'setup.review.allSet' : 'setup.review.missingTitle')}
        </h1>
        <p>{t(ai ? 'setup.review.ready' : 'setup.review.needsAi', { name })}</p>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {ai ? (
        <Button variant="primary" onClick={finish} busy={busy}>
          {t('setup.review.chat', { name })}
        </Button>
      ) : (
        <div className="stack-8">
          <Button variant="primary" disabled={busy} onClick={onConnectAi}>
            {t('setup.review.connectAi')}
          </Button>
          <Button variant="quiet" onClick={finish} busy={busy}>
            {t('setup.review.skip')}
          </Button>
        </div>
      )}
      {ai && left.length > 0 && (
        <p className="supporting">
          {t('setup.review.left', { list: formatList(left.map((step) => t(`setup.review.steps.${step}`))) })}
        </p>
      )}
    </main>
  );
}
