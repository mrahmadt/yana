import type { SetupProgress, StepState, TrackedStep } from '@app/contracts';
import { CheckCircle2, Circle, Clock } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useState } from 'react';
import { api, errorText } from '../api';
import { Button, Notice } from '../components/ui';
import { StepFooter, type StepProps } from './footer';

const ROWS: { step: TrackedStep; name: string }[] = [
  { step: 'server', name: 'Your server' },
  { step: 'ai', name: 'AI connection and models' },
  { step: 'memory', name: 'Assistant memory' },
  { step: 'search', name: 'Web search' },
  { step: 'remote', name: 'Access from anywhere' },
  { step: 'assistant', name: 'Your first assistant' },
];

const OUTCOME: Record<StepState, { word: string; tone: string; Icon: typeof Circle }> = {
  done: { word: 'Ready', tone: 'passed', Icon: CheckCircle2 },
  later: { word: 'Left for later', tone: 'muted', Icon: Clock },
  pending: { word: 'Not set up', tone: 'warning', Icon: Circle },
};

export function ReviewStep({
  progress,
  onNext,
  onBack,
  onOpen,
}: StepProps & { progress: SetupProgress; onOpen: (step: TrackedStep) => void }) {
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
      <p className="supporting">Check what is set up. Anything left for later can be set up in Settings.</p>
      <ul className="list">
        {ROWS.map(({ step, name }) => {
          const outcome = OUTCOME[progress.steps[step]];
          return (
            <li key={step}>
              <div className="stack-8">
                <span className="label">{name}</span>
                <span className={`status ${outcome.tone}`}>
                  <outcome.Icon size={16} aria-hidden="true" />
                  {outcome.word}
                </span>
              </div>
              <Button variant="tonal" onClick={() => onOpen(step)}>
                {progress.steps[step] === 'done' ? 'Review' : 'Set up'}
                <span className="visually-hidden"> {name}</span>
              </Button>
            </li>
          );
        })}
      </ul>

      <section className="stack" aria-labelledby="mobile-title">
        <h2 id="mobile-title">Get the mobile app</h2>
        <p className="supporting">
          Use Yana on your iPhone or Android phone. Scan the code with your phone’s camera to open the download page.
        </p>
        <div className="qr">
          <QRCodeSVG value={progress.mobileDownloadUrl} size={184} marginSize={4} title="Mobile app download page" />
        </div>
        <p>
          <a href={progress.mobileDownloadUrl} target="_blank" rel="noreferrer">
            Open the download page ↗
          </a>
        </p>
      </section>

      {error && <Notice tone="error">{error}</Notice>}
      <StepFooter onBack={onBack}>
        <Button variant="primary" onClick={finish} busy={busy}>
          Finish setup
        </Button>
      </StepFooter>
    </div>
  );
}
