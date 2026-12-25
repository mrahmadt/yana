import { Trans, useTranslation } from 'react-i18next';
import { useTurnOnComputer } from '../chat/computer-offer';
import { Button, Notice } from '../components/ui';

// A file was refused only because the assistant's computer is off: turns it on, and then says to add the file again.
export function ComputerNeeded({
  assistantId,
  name,
  on,
  onTurnedOn,
}: {
  assistantId: string;
  name: string;
  on: boolean;
  onTurnedOn: () => void;
}) {
  const { t } = useTranslation();
  const { busy, error, turnOn } = useTurnOnComputer(assistantId, onTurnedOn);
  return (
    <div role="status">
      <Notice>
        <div className="stack">
          <p>
            <Trans
              i18nKey={on ? 'files.computerNowOn' : 'files.computerOff'}
              values={{ name }}
              components={{ name: <bdi /> }}
            />
          </p>
          {!on && (
            <div>
              <Button busy={busy} onClick={turnOn}>
                {t('files.turnOnComputer')}
              </Button>
            </div>
          )}
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </Notice>
    </div>
  );
}
