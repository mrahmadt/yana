import { type ReactNode, useEffect, useRef } from 'react';
import { formatNumber } from '../i18n/format';

export type FilterChip<Id> = {
  id: Id;
  label: string;
  icon?: ReactNode;
  count?: number;
  // The count in words, for a screen reader: "3 files".
  countWords?: string;
};

// Chips that filter the list under them, one chosen at a time. On a narrow page they scroll sideways.
export function FilterChips<Id extends string | null>({
  label,
  chips,
  chosen,
  onChoose,
}: {
  label: string;
  chips: FilterChip<Id>[];
  chosen: Id;
  onChoose: (id: Id) => void;
}) {
  const line = useRef<HTMLFieldSetElement>(null);
  // Back on a page that had one chosen further on: it is in view, also in a line that scrolls sideways.
  useEffect(() => {
    const box = line.current?.getBoundingClientRect();
    const chip = line.current?.querySelector('[aria-pressed="true"]')?.getBoundingClientRect();
    if (!line.current || !box || !chip) return;
    // Not `scrollIntoView`, which also scrolls the page.
    if (chip.right > box.right) line.current.scrollLeft += chip.right - box.right;
    else if (chip.left < box.left) line.current.scrollLeft += chip.left - box.left;
  }, []);
  return (
    <fieldset ref={line} className="plain-fieldset filter-chips">
      <legend className="visually-hidden">{label}</legend>
      {chips.map((chip) => {
        const on = chosen === chip.id;
        return (
          <button
            key={chip.id ?? ''}
            type="button"
            className={`filter-chip ${on ? 'on' : ''}`}
            aria-pressed={on}
            title={chip.label}
            onClick={() => onChoose(chip.id)}
          >
            {chip.icon}
            <bdi className="filter-chip-name">{chip.label}</bdi>
            {chip.count !== undefined && (
              <span className="filter-chip-count" aria-hidden={chip.countWords ? true : undefined}>
                {formatNumber(chip.count)}
              </span>
            )}
            {chip.countWords && <span className="visually-hidden">{chip.countWords}</span>}
          </button>
        );
      })}
    </fieldset>
  );
}
