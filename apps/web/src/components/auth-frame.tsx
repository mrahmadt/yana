import type { ReactNode } from 'react';
import { Logo } from './ui';

// A page with one thing on it, before or outside the app: the logo over one card in the middle.
export function AuthFrame({
  title,
  text,
  children,
  below,
}: {
  title?: ReactNode;
  // One line under the title.
  text?: ReactNode;
  children?: ReactNode;
  // Under the card, such as help for a lost password.
  below?: ReactNode;
}) {
  return (
    <main className="auth-page">
      <div className="auth-frame">
        <Logo />
        <div className="auth-card stack">
          {title && (
            <div className="auth-head">
              <h1>{title}</h1>
              {text && <p className="supporting">{text}</p>}
            </div>
          )}
          {children}
        </div>
        {below}
      </div>
    </main>
  );
}
