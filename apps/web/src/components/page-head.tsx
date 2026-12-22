import type { ReactNode } from 'react';

// The start of a page: its title, one line about it, and its main action at the end.
export function PageHead({ title, intro, action }: { title: ReactNode; intro?: ReactNode; action?: ReactNode }) {
  return (
    <header className="page-start">
      <div className="page-start-words">
        <h1>{title}</h1>
        {intro && <p className="supporting">{intro}</p>}
      </div>
      {action && <div className="page-start-action">{action}</div>}
    </header>
  );
}
