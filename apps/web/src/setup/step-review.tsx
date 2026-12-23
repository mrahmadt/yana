import type { SetupProgress, TrackedStep } from '@app/contracts';
import {
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  Globe,
  type LucideIcon,
  MessageCircle,
  QrCode,
  Server,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Button, Notice } from '../components/ui';
import { StepFooter, type StepProps } from './footer';

const ROWS: { step: TrackedStep; Icon: LucideIcon }[] = [
  { step: 'server', Icon: Server },
  { step: 'ai', Icon: Sparkles },
  { step: 'memory', Icon: Brain },
  { step: 'search', Icon: Globe },
  { step: 'remote', Icon: Smartphone },
  { step: 'assistant', Icon: MessageCircle },
];

// An assistant is there and an AI answers for it.
export const canChat = (progress: SetupProgress) => progress.steps.ai === 'done' && progress.steps.assistant === 'done';

// The last page: start now, or first set up what was left for later.
export function ReviewStep({
  progress,
  onNext,
  onBack,
  onOpen,
}: StepProps & { progress: SetupProgress; onOpen: (step: TrackedStep) => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(false);
  const codeId = useId();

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

  const ready = canChat(progress);
  const left = ROWS.filter(({ step }) => progress.steps[step] !== 'done');
  const done = ROWS.filter(({ step }) => progress.steps[step] === 'done');
  return (
    <div className="stack-24">
      <p className="supporting">
        {ready
          ? t('setup.review.start', { server: progress.serverName })
          : t(progress.steps.ai === 'done' ? 'setup.review.needsAssistant' : 'setup.review.needsAi')}
      </p>
      {error && <Notice tone="error">{error}</Notice>}
      <div>
        <Button variant="primary" onClick={finish} busy={busy}>
          {t(ready ? 'setup.review.chat' : 'setup.review.open')}
        </Button>
      </div>

      <section className="stack-8" aria-labelledby={`${codeId}-left`}>
        <h2 className="label" id={`${codeId}-left`}>
          {t('setup.review.left')}
        </h2>
        <ul className="card row-card">
          {left.map(({ step, Icon }) => (
            <li key={step} className="row-line">
              <span className="icon-tile">
                <Icon size={18} aria-hidden="true" />
              </span>
              <span className="tight grow">
                <span className="label">{t(`setup.review.rows.${step}`)}</span>
                <span className="supporting">{t(`setup.review.about.${step}`)}</span>
              </span>
              <Button onClick={() => onOpen(step)}>
                {t('setup.review.setUp')}
                <span className="visually-hidden"> {t(`setup.review.rows.${step}`)}</span>
              </Button>
            </li>
          ))}
          <li>
            <div className="row-line">
              <span className="icon-tile">
                <QrCode size={18} aria-hidden="true" />
              </span>
              <span className="tight grow">
                <span className="label">{t('setup.review.mobileTitle')}</span>
                <span className="supporting">{t('setup.review.mobileText')}</span>
              </span>
              <Button aria-expanded={showCode} aria-controls={codeId} onClick={() => setShowCode(!showCode)}>
                {t(showCode ? 'setup.review.hideCode' : 'setup.review.showCode')}
                {showCode ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
              </Button>
            </div>
            <div id={codeId} className="stack setup-code" hidden={!showCode}>
              <div className="qr">
                <QRCodeSVG
                  value={progress.mobileDownloadUrl}
                  size={184}
                  marginSize={4}
                  title={t('setup.review.qrTitle')}
                />
              </div>
              <p>
                <a href={progress.mobileDownloadUrl} target="_blank" rel="noreferrer">
                  {t('setup.review.openDownload')}
                </a>
              </p>
            </div>
          </li>
        </ul>
      </section>

      {done.length > 0 && (
        <section className="stack-8" aria-labelledby={`${codeId}-done`}>
          <h2 className="label" id={`${codeId}-done`}>
            {t('setup.review.done')}
          </h2>
          <ul className="card row-card">
            {done.map(({ step }) => (
              <li key={step} className="row-line short">
                <Check size={16} className="done" aria-hidden="true" />
                <span className="grow">{t(`setup.review.rows.${step}`)}</span>
                <Button variant="tonal" onClick={() => onOpen(step)}>
                  {t('setup.review.review')}
                  <span className="visually-hidden"> {t(`setup.review.rows.${step}`)}</span>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <StepFooter onBack={onBack} />
    </div>
  );
}
