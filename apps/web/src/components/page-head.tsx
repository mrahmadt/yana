import type { ReactNode, Ref } from 'react';

// The start of a page: its title, one line about it, and its main action at the end. `back`: a link before the title.
// `heading`: for a page that moves the keyboard to its title.
export function PageHead({
  title,
  intro,
  back,
  action,
  heading,
}: {
  title: ReactNode;
  intro?: ReactNode;
  back?: ReactNode;
  action?: ReactNode;
  heading?: Ref<HTMLHeadingElement>;
}) {
  return (
    <header className="page-start">
      {back}
      <div className="page-start-words">
        <h1 ref={heading} tabIndex={heading ? -1 : undefined}>
          {title}
        </h1>
        {intro && <p className="supporting">{intro}</p>}
      </div>
      {action && <div className="page-start-action">{action}</div>}
    </header>
  );
}
