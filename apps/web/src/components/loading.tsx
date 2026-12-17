import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { WorkingKite } from './kite';

// A quick load shows nothing; a slower one shows the shape of what is coming; a whole page that is still waiting
// shows the kite flying, with words for what it waits for.
const SHAPE_AFTER_MS = 300;
const KITE_AFTER_MS = 1000;

type Shape = 'chat' | 'rows' | 'form';

const useAfter = (ms: number) => {
  const [passed, setPassed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setPassed(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return passed;
};

function Bones({ shape }: { shape: Shape }) {
  if (shape === 'chat')
    return (
      <div className="bones bones-chat">
        <div className="bones-message">
          <span className="bone bone-mark" />
          <span className="bones-lines">
            <span className="bone bone-line" />
            <span className="bone bone-line" />
            <span className="bone bone-line short" />
          </span>
        </div>
        <span className="bone bone-bubble" />
        <div className="bones-message">
          <span className="bone bone-mark" />
          <span className="bones-lines">
            <span className="bone bone-line" />
            <span className="bone bone-line short" />
          </span>
        </div>
      </div>
    );
  if (shape === 'rows')
    return (
      <div className="bones">
        <span className="bone bone-row" />
        <span className="bone bone-row" />
        <span className="bone bone-row" />
      </div>
    );
  return (
    <div className="bones">
      <span className="bone bone-line short" />
      <span className="bone bone-field" />
      <span className="bone bone-line short" />
      <span className="bone bone-field" />
      <span className="bone bone-button" />
    </div>
  );
}

// While content loads: the shape of the content, and on a whole page, the kite and `label` after a second.
export function Loading({
  shape = 'form',
  label,
  kite,
  page = false,
}: {
  shape?: Shape;
  label?: string;
  kite?: string;
  page?: boolean;
}) {
  const { t } = useTranslation();
  const text = label ?? t('common.loading');
  const showShape = useAfter(SHAPE_AFTER_MS);
  const showKite = useAfter(KITE_AFTER_MS) && page;
  return (
    <div className={`loading ${page ? 'page-loading' : ''}`} role="status" aria-busy="true">
      {!showKite && <span className="visually-hidden">{text}</span>}
      {showShape && <Bones shape={shape} />}
      {showKite && (
        <div className="loading-kite">
          <WorkingKite kite={kite} size="large" />
          <span className="supporting">{text}</span>
        </div>
      )}
    </div>
  );
}

// While an action the person started is on its way: a small flying kite and what it waits for.
export function Waiting({ label, kite }: { label: string; kite?: string }) {
  return (
    <p className="status muted waiting" role="status">
      <WorkingKite kite={kite} size="small" />
      {label}
    </p>
  );
}
