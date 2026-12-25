import { type KeyboardEvent, type ReactNode, useId, useRef } from 'react';

// One keyboard stop for a row of related views. Arrows follow the visual order, including in right-to-left text.
export function Tabs<T extends string>({
  label,
  tabs,
  selected,
  onSelect,
  children,
  keep = {},
}: {
  label: string;
  tabs: { id: T; label: string }[];
  selected: T;
  onSelect: (id: T) => void;
  // The selected view; one that must go on while another is selected is in `keep` instead.
  children?: ReactNode;
  keep?: Partial<Record<T, ReactNode>>;
}) {
  const group = useId();
  const list = useRef<HTMLDivElement>(null);
  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
      const forward = (event.key === 'ArrowRight') !== rtl;
      next = (index + (forward ? 1 : -1) + tabs.length) % tabs.length;
    } else return;
    event.preventDefault();
    const tab = tabs[next];
    if (!tab) return;
    list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
    onSelect(tab.id);
  }
  return (
    <>
      <div className="tabs" role="tablist" aria-label={label} ref={list}>
        {tabs.map(({ id, label }, index) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`${group}-${id}`}
            aria-controls={`${group}-${id}-panel`}
            aria-selected={selected === id}
            tabIndex={selected === id ? 0 : -1}
            onClick={() => onSelect(id)}
            onKeyDown={(event) => move(event, index)}
          >
            {label}
          </button>
        ))}
      </div>
      {tabs.map(({ id }) => (
        <div
          key={id}
          id={`${group}-${id}-panel`}
          aria-labelledby={`${group}-${id}`}
          role="tabpanel"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Tab from the selected tab must reach its read-only panel.
          tabIndex={0}
          hidden={selected !== id}
        >
          {keep[id] ?? (selected === id && children)}
        </div>
      ))}
    </>
  );
}
