import { AlertTriangle, CheckCircle2, Eye, EyeOff, Info, Loader2, XCircle } from 'lucide-react';
import { type ComponentProps, type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import compactDark from '../../../../brand/logo/svg/yana-compact-color-dark.svg';
import compactLight from '../../../../brand/logo/svg/yana-compact-color-light.svg';
import logoDark from '../../../../brand/logo/svg/yana-horizontal-color-dark.svg';
import logoLight from '../../../../brand/logo/svg/yana-horizontal-color-light.svg';
import { dirOf } from '../chat/direction';

type Variant = 'primary' | 'secondary' | 'tonal' | 'quiet' | 'danger-outline' | 'danger';

export function Button({
  variant = 'secondary',
  busy = false,
  disabled,
  children,
  className,
  ...props
}: ComponentProps<'button'> & { variant?: Variant; busy?: boolean }) {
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

// A password's input, with a button that shows what was typed. Goes inside a Field.
export function PasswordInput(props: Omit<ComponentProps<'input'>, 'type' | 'className'>) {
  const { t } = useTranslation();
  const [shown, setShown] = useState(false);
  const label = shown ? t('common.hidePassword') : t('common.showPassword');
  return (
    <div className="password-field">
      <input
        {...props}
        className="input"
        type={shown ? 'text' : 'password'}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
      />
      <button type="button" className="icon-button" aria-label={label} title={label} onClick={() => setShown(!shown)}>
        {shown ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
      </button>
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
      {/* A sentence alone may come from the server, in another language than the page. */}
      <div className="stack-8" dir={typeof children === 'string' ? dirOf(children) : undefined}>
        {children}
      </div>
    </div>
  );
}

// `compact`: without the kite's tail, for a header or a menu.
export function Logo({ className, compact }: { className?: string; compact?: boolean }) {
  return (
    <>
      {/* i18next-instrument-ignore: a name, not text */}
      <img className={`logo logo-light ${className ?? ''}`} src={compact ? compactLight : logoLight} alt="Yana" />
      {/* i18next-instrument-ignore: a name, not text */}
      <img className={`logo logo-dark ${className ?? ''}`} src={compact ? compactDark : logoDark} alt="Yana" />
    </>
  );
}

// The whole screen while the app starts. index.html holds the same markup, so it shows before the code arrives.
export function AppLoading() {
  const { t } = useTranslation();
  return (
    <div className="app-loading" role="status">
      <Logo className="app-loading-logo" />
      <div className="app-loading-progress">
        <span className="app-loading-line" aria-hidden="true" />
        <span className="supporting">{t('app.starting')}</span>
      </div>
    </div>
  );
}

// One of a few short options, drawn as segments that share a row: a radio group, so arrow keys move the choice.
export function SegmentedChoice<T extends string>({
  label,
  hint,
  options,
  value,
  onChange,
}: {
  label: string;
  hint?: ReactNode;
  options: { value: T; label: ReactNode; disabled?: boolean }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div
      role="radiogroup"
      className="field"
      aria-labelledby={`${id}-label`}
      aria-describedby={hint ? `${id}-hint` : undefined}
    >
      <span id={`${id}-label`} className="label">
        {label}
      </span>
      <div className="segmented">
        {options.map((option) => (
          <label key={option.value} className="segment">
            <input
              type="radio"
              className="visually-hidden"
              name={id}
              checked={value === option.value}
              disabled={option.disabled}
              onChange={() => onChange(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
      {hint && (
        <p id={`${id}-hint`} className="supporting" aria-live="polite">
          {hint}
        </p>
      )}
    </div>
  );
}

// A setting that applies at once: its words, an optional line about it, and the switch. The whole row is its target.
export function Switch({
  label,
  description,
  checked,
  busy = false,
  disabled = false,
  onChange,
}: {
  label: string;
  description?: ReactNode;
  checked: boolean;
  busy?: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <label className="switch-row">
      <span className="switch-text">
        <span className="label">{label}</span>
        {description && (
          <span id={`${id}-description`} className="supporting">
            {description}
          </span>
        )}
      </span>
      <input
        type="checkbox"
        role="switch"
        className="switch"
        checked={checked}
        aria-checked={checked}
        disabled={busy || disabled}
        aria-busy={busy || undefined}
        aria-describedby={description ? `${id}-description` : undefined}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}
