import { ChevronDown, ChevronUp, MoreHorizontal, X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useRowSwipe } from '../phone/row-swipe';
import { MenuBox, SheetGrip, showsSheets } from '../phone/sheet';

// A modal dialog on the browser's own <dialog>: it keeps focus inside, closes on Escape and returns focus on close.
export function Dialog({
  open,
  title,
  intro,
  icon,
  onClose,
  onBack,
  busy,
  className,
  actions,
  children,
}: {
  open: boolean;
  title: ReactNode;
  // One short line under the title.
  intro?: ReactNode;
  // Before the title: what the dialog is about, such as the kind of a vault item.
  icon?: ReactNode;
  onClose: () => void;
  // Escape and Android's back go one step back inside the dialog instead of closing it, and no finger pulls it away.
  onBack?: () => void;
  busy?: boolean;
  // `sheet`: a bottom sheet on a phone, a small dialog on wider screens.
  className?: string;
  // Buttons in the header, before Close.
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // A sheet does not open with a ring around its Close button: the sheet itself has the focus.
      if (showsSheets() && document.activeElement?.matches('.dialog-header .icon-button')) {
        dialog.tabIndex = -1;
        dialog.focus();
      }
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);
  // The browser returns focus when a dialog closes, but not when it goes away while open.
  const opener = useRef(typeof document === 'undefined' ? null : document.activeElement);
  useLayoutEffect(
    () => () => {
      queueMicrotask(() => {
        if (document.activeElement === document.body && opener.current instanceof HTMLElement) opener.current.focus();
      });
    },
    [],
  );
  return (
    <dialog
      ref={ref}
      className={`dialog ${className ?? ''}`}
      aria-labelledby={titleId}
      // React also passes on the events of a dialog inside this one.
      onClose={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        const sheet = showsSheets();
        if (busy || sheet || onBack) event.preventDefault();
        if (busy) return;
        // Closed from here and not by the browser, a sheet slides away.
        if (onBack) onBack();
        else if (sheet) onClose();
      }}
    >
      {open && <SheetGrip onClose={busy || onBack ? undefined : onClose} />}
      {open && (
        <div className="stack">
          <div className="dialog-header">
            {icon}
            <div className="dialog-words">
              <h2 id={titleId}>{title}</h2>
              {intro && <p className="supporting">{intro}</p>}
            </div>
            {actions}
            <button
              type="button"
              className="icon-button"
              aria-label={t('common.close')}
              title={t('common.close')}
              disabled={busy}
              onClick={onClose}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}

// `icon`: shown before the label, from Lucide.
// `off`: why it cannot be chosen now, shown under its label.
// `atOnce`: a risky item that does not ask first, so that a swipe of the row does not do it.
export type MenuItem = {
  label: string;
  onSelect: () => void;
  danger?: boolean;
  icon?: ReactNode;
  off?: string;
  atOnce?: boolean;
};

// The ⋯ menu of a list row. Risky items come last, after a separator.
export function RowMenu({ label, items, disabled }: { label: string; items: MenuItem[]; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    wrapper.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const safe = items.filter((item) => !item.danger);
  const risky = items.filter((item) => item.danger);
  useRowSwipe(wrapper, disabled ? undefined : risky.find((item) => !item.off && !item.atOnce));
  const render = (item: MenuItem) => (
    <button
      key={item.label}
      type="button"
      role="menuitem"
      className={`menu-item ${item.danger ? 'danger' : ''}`}
      aria-disabled={item.off ? true : undefined}
      onClick={() => {
        if (item.off) return;
        close();
        item.onSelect();
      }}
    >
      {item.icon}
      {item.off ? (
        <span className="stack-4">
          {item.label}
          <span className="supporting">{item.off}</span>
        </span>
      ) : (
        item.label
      )}
    </button>
  );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the menu from any item inside it.
    <div
      ref={wrapper}
      className="menu-wrapper"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          // Only the menu, not the dialog that it is in.
          event.preventDefault();
          event.stopPropagation();
          close();
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          const all = [...(wrapper.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
          const index = all.indexOf(document.activeElement as HTMLButtonElement);
          all[(index + (event.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
          event.preventDefault();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        disabled={disabled}
        className="icon-button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(!open)}
      >
        <MoreHorizontal size={18} aria-hidden="true" />
      </button>
      {open && !disabled && (
        <MenuBox id={menuId} onClose={close}>
          {safe.map(render)}
          {safe.length > 0 && risky.length > 0 && <hr className="menu-separator" />}
          {risky.map(render)}
        </MenuBox>
      )}
    </div>
  );
}

// `action`: drawn beside the toggle, told whether the disclosure is open.
export function Disclosure({
  label,
  action,
  startOpen = false,
  children,
}: {
  label: string;
  startOpen?: boolean;
  action?: (open: boolean) => ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  const id = useId();
  const toggle = (
    <button
      type="button"
      className="button tonal disclosure"
      aria-expanded={open}
      aria-controls={id}
      onClick={() => setOpen(!open)}
    >
      {label}
      {open ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
    </button>
  );
  return (
    <div className="stack">
      {action ? (
        <div className="disclosure-head">
          {toggle}
          {action(open)}
        </div>
      ) : (
        toggle
      )}
      <div id={id} hidden={!open} className="stack">
        {children}
      </div>
    </div>
  );
}

// A small show/hide control in words, with no box, for secondary detail inside a reply: "8 results ▾". Without
// `expanded` it only shows more, and goes away once it has.
export function TextToggle({
  label,
  name,
  expanded,
  controls,
  onClick,
}: {
  label: string;
  // The label for a screen reader, where several stand in one list: "Show more about search".
  name?: string;
  expanded?: boolean;
  controls?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="text-toggle"
      aria-label={name}
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onClick}
    >
      {label}
      {expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
    </button>
  );
}

// A menu opened by a button whose look the caller gives, for the space switcher and the account menu.
export function MenuButton({
  label,
  title,
  trigger,
  className,
  placement,
  disabled,
  children,
}: {
  label: string;
  // For a button that is only an icon.
  title?: string;
  trigger: ReactNode;
  className?: string;
  // `auto` opens towards the side of the window with more room, for a button that may be anywhere in a list.
  placement: 'up' | 'down' | 'auto';
  disabled?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [side, setSide] = useState<'up' | 'down'>('down');
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    const items = wrapper.current;
    const first = items?.querySelector<HTMLElement>('[role="menuitem"][aria-current]');
    (first ?? items?.querySelector<HTMLElement>('[role="menuitem"]'))?.focus();
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the menu from any item inside it.
    <div
      ref={wrapper}
      className="menu-wrapper"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          // Only the menu, not the drawer or the dialog that it is in.
          event.preventDefault();
          event.stopPropagation();
          close();
        }
        const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
        const forward = event.key === 'ArrowDown' || event.key === (rtl ? 'ArrowLeft' : 'ArrowRight');
        if (forward || event.key === 'ArrowUp' || event.key === (rtl ? 'ArrowRight' : 'ArrowLeft')) {
          const all = [
            ...(wrapper.current?.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]') ?? []),
          ];
          const index = all.indexOf(document.activeElement as HTMLElement);
          all[(index + (forward ? 1 : all.length - 1)) % all.length]?.focus();
          event.preventDefault();
        }
      }}
    >
      <button
        ref={button}
        type="button"
        className={className}
        disabled={disabled}
        aria-label={label}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => {
          const box = button.current?.getBoundingClientRect();
          if (box) setSide(box.top > window.innerHeight - box.bottom ? 'up' : 'down');
          setOpen(!open);
        }}
      >
        {trigger}
      </button>
      {open && (
        <MenuBox id={menuId} className={placement === 'auto' ? side : placement} onClose={close}>
          {children(close)}
        </MenuBox>
      )}
    </div>
  );
}

// Destructive confirmations name the loss. Use primary for an action that keeps the person's data.
export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel,
  variant = 'danger',
  className,
  busy,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  // Instead of Cancel.
  cancelLabel?: string;
  variant?: 'primary' | 'danger';
  className?: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} title={title} onClose={onClose} className={className} busy={busy}>
      <div className="stack">
        <div className="stack-8">{body}</div>
        <div className="row spread">
          <button type="button" className="button quiet" onClick={onClose} disabled={busy}>
            {cancelLabel ?? t('common.cancel')}
          </button>
          <button
            type="button"
            className={`button ${variant}`}
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
