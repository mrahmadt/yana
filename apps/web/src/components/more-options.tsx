import { ChevronDown, ChevronUp } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

const NONE = {};

// Fields that most people do without, behind one row that names them. Open from the start when one of them has a value, and when one has a problem.
export function MoreOptions({
  title,
  what,
  startOpen,
  problems = NONE,
  fields = [],
  children,
}: {
  // "More options" when it is not given.
  title?: string;
  what: string;
  startOpen: boolean;
  // The problems that the last Save found, and which fields are in here: each Save that finds one of them opens it.
  problems?: Partial<Record<string, unknown>>;
  fields?: string[];
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(startOpen);
  const [seen, setSeen] = useState<object>();
  const id = useId();
  if (seen !== problems) {
    setSeen(problems);
    if (fields.some((field) => problems[field])) setOpen(true);
  }
  return (
    <div className="more-options">
      <button
        type="button"
        className="more-options-toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <span className="tight">
          <span className="label">{title ?? t('common.moreOptions')}</span>
          <span className="supporting">{what}</span>
        </span>
        {open ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
      </button>
      <div id={id} hidden={!open} className="stack more-options-fields">
        {children}
      </div>
    </div>
  );
}
