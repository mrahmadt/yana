import { AlertTriangle, CheckCircle2, Info, Loader2, XCircle } from 'lucide-react';
import { type ButtonHTMLAttributes, type ReactNode, useId } from 'react';
import logoDark from '../../../../brand/logo/svg/yana-horizontal-color-dark.svg';
import logoLight from '../../../../brand/logo/svg/yana-horizontal-color-light.svg';

type Variant = 'primary' | 'secondary' | 'tonal' | 'quiet' | 'danger-outline' | 'danger';

export function Button({
  variant = 'secondary',
  busy = false,
  disabled,
  children,
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      className={`button ${variant === 'secondary' ? '' : variant} ${className ?? ''}`}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
    >
      {busy && <Loader2 className="spinner" aria-hidden="true" />}
      {children}
    </button>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: (props: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode;
}) {
  const id = useId();
  const described = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(' ');
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      {children({ id, 'aria-describedby': described || undefined, 'aria-invalid': error ? true : undefined })}
      {hint && (
        <p id={`${id}-hint`} className="supporting">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}

export function Notice({
  tone = 'information',
  children,
}: {
  tone?: 'information' | 'error' | 'success' | 'warning';
  children: ReactNode;
}) {
  const Icon =
    tone === 'error' ? XCircle : tone === 'success' ? CheckCircle2 : tone === 'warning' ? AlertTriangle : Info;
  return (
    <div className={`notice ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon size={18} aria-hidden="true" />
      <div className="stack-8">{children}</div>
    </div>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <>
      <img className={`logo logo-light ${className ?? ''}`} src={logoLight} alt="Yana" />
      <img className={`logo logo-dark ${className ?? ''}`} src={logoDark} alt="Yana" />
    </>
  );
}

// The whole screen while the app starts. index.html holds the same markup, so it shows before the code arrives.
export function AppLoading() {
  return (
    <div className="app-loading" role="status">
      <Logo className="app-loading-logo" />
      <div className="app-loading-progress">
        <span className="app-loading-line" aria-hidden="true" />
        <span className="supporting">Loading</span>
      </div>
    </div>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <p className="status muted" role="status">
      <Loader2 className="spinner" aria-hidden="true" />
      {label}
    </p>
  );
}
