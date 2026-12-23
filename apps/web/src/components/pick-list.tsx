import type { ReactNode } from 'react';

export type Pick<T extends string> = {
  value: T;
  icon: ReactNode;
  // The icon's soft color.
  tone?: 'information' | 'warning';
  title: ReactNode;
  text?: ReactNode;
};

// A choice of one from a few, each explained where it is chosen: rows in one card, with the round mark at the end.
// `last`: a row after them that does something else, such as finding where you are.
export function PickList<T extends string>({
  label,
  hideLabel,
  picks,
  value,
  disabled,
  onPick,
  last,
}: {
  label: string;
  hideLabel?: boolean;
  picks: Pick<T>[];
  value: T | null;
  disabled?: boolean;
  onPick: (value: T) => void;
  last?: ReactNode;
}) {
  return (
    <fieldset className="plain-fieldset stack-8" disabled={disabled}>
      <legend className={hideLabel ? 'visually-hidden' : 'label'}>{label}</legend>
      <div className="card row-card">
        {picks.map((pick) => (
          <label key={pick.value} className="row-card-row pick">
            <span className="icon-tile" data-tone={pick.tone}>
              {pick.icon}
            </span>
            <span className="tight grow">
              <span className="label">{pick.title}</span>
              {pick.text && <span className="supporting">{pick.text}</span>}
            </span>
            <input type="radio" name={label} checked={value === pick.value} onChange={() => onPick(pick.value)} />
          </label>
        ))}
        {last}
      </div>
    </fieldset>
  );
}
