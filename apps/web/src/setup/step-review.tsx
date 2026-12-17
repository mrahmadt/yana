import type { SetupProgress, StepState, TrackedStep } from '@app/contracts';
import { CheckCircle2, Circle, Clock } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Button, Notice } from '../components/ui';
import { StepFooter, type StepProps } from './footer';

const ROWS: TrackedStep[] = ['server', 'ai', 'memory', 'search', 'remote', 'assistant'];

// The word for each state is `setup.review.outcome.<state>`.
const OUTCOME: Record<StepState, { tone: string; Icon: typeof Circle }> = {
  done: { tone: 'passed', Icon: CheckCircle2 },
  later: { tone: 'muted', Icon: Clock },
  pending: { tone: 'warning', Icon: Circle },
};

export function ReviewStep({
  progress,
  onNext,
  onBack,
  onOpen,
}: StepProps & { progress: SetupProgress; onOpen: (step: TrackedStep) => void }) {
  const { t } = useTranslation();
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

  return (
    <div className="stack-24">
      <p className="supporting">{t('setup.review.intro')}</p>
      <ul className="list">
        {ROWS.map((step) => {
          const name = t(`setup.review.rows.${step}`);
          const outcome = OUTCOME[progress.steps[step]];
          return (
            <li key={step}>
              <div className="stack-8">
                <span className="label">{name}</span>
                <span className={`status ${outcome.tone}`}>
                  <outcome.Icon size={16} aria-hidden="true" />
                  {t(`setup.review.outcome.${progress.steps[step]}`)}
                </span>
              </div>
              <Button variant="tonal" onClick={() => onOpen(step)}>
                {progress.steps[step] === 'done' ? t('setup.review.review') : t('setup.review.setUp')}
                <span className="visually-hidden"> {name}</span>
              </Button>
            </li>
          );
        })}
      </ul>

      <section className="stack" aria-labelledby="mobile-title">
        <h2 id="mobile-title">{t('setup.review.mobileTitle')}</h2>
        <p className="supporting">{t('setup.review.mobileText')}</p>
        <div className="qr">
          <QRCodeSVG value={progress.mobileDownloadUrl} size={184} marginSize={4} title={t('setup.review.qrTitle')} />
        </div>
        <p>
          <a href={progress.mobileDownloadUrl} target="_blank" rel="noreferrer">
            {t('setup.review.openDownload')}
          </a>
        </p>
      </section>

      {error && <Notice tone="error">{error}</Notice>}
      <StepFooter onBack={onBack}>
        <Button variant="primary" onClick={finish} busy={busy}>
          {t('setup.review.finish')}
        </Button>
      </StepFooter>
    </div>
  );
}
