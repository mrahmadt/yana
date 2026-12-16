import type { ReactNode } from 'react';
import { Button } from '../components/ui';

// The buttons under a step: Back at the start, then Set up later and the step's own action at the end.
export function StepFooter({
  onBack,
  later,
  children,
}: {
  onBack?: () => void;
  later?: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="setup-footer">
      {onBack && <Button onClick={onBack}>Back</Button>}
      <div className="end">
        {later && (
          <Button variant="quiet" onClick={later}>
            Set up later
          </Button>
        )}
        {children}
      </div>
    </div>
  );
}

export type StepProps = {
  onNext: () => void;
  onBack?: () => void;
  onLater?: () => void;
  // In Settings the same screens save in place.
  inSettings?: boolean;
};
