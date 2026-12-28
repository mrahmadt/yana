import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronDown } from 'lucide-react';
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KEPT, type Press, press, pressesFor, type ScreenKey } from './screen-typing';

// What stands on the keys, the same in every language.
const CAPS = { escape: 'Esc', tab: 'Tab', control: 'Ctrl' };
// Less than any phone's keyboard is high, and more than its row of suggestions.
const KEYBOARD_PX = 120;
const ARROWS = [
  ['ArrowLeft', 'screen.left', ArrowLeft],
  ['ArrowUp', 'screen.up', ArrowUp],
  ['ArrowDown', 'screen.down', ArrowDown],
  ['ArrowRight', 'screen.right', ArrowRight],
] as const;

export type ScreenKeyboardHandle = {
  open: () => void;
  // The computer's caret may be elsewhere now: what was typed before is not corrected any more.
  forget: () => void;
};

// Lets a phone or a tablet type on the computer: a field that is not seen brings up its keyboard, and what is typed
// goes on as keys. Over the keyboard stands a row of the keys that it lacks.
export function ScreenKeyboard({
  ref,
  onOpen,
  send,
}: {
  ref: Ref<ScreenKeyboardHandle>;
  onOpen: (open: boolean) => void;
  // Without `down`, the key is pressed and let go.
  send: (key: Press, down?: boolean) => void;
}) {
  const { t } = useTranslation();
  const field = useRef<HTMLTextAreaElement>(null);
  const before = useRef(KEPT);
  const [open, setOpen] = useState(false);
  // Ctrl holds for the next key.
  const [control, setControl] = useState(false);

  const forget = () => {
    before.current = KEPT;
    // An older Safari would give the field the focus for this.
    if (!field.current || document.activeElement !== field.current) return;
    field.current.value = KEPT;
    field.current.setSelectionRange(KEPT.length, KEPT.length);
  };
  useImperativeHandle(ref, () => ({ open: () => field.current?.focus(), forget }));

  // What the keyboard covers in a browser; the iPhone's app says it itself (`--keyboard`). Android's back gesture puts the
  // keyboard away and leaves the focus: the window is higher again then.
  useEffect(() => {
    const view = window.visualViewport;
    if (!open || !view) return;
    const page = document.documentElement;
    const { width } = view;
    // The keyboard is not up yet.
    const full = view.height;
    let up = false;
    let settled: ReturnType<typeof setTimeout>;
    const resized = () => {
      clearTimeout(settled);
      // While Android's keyboard comes up, the height jumps down and back.
      settled = setTimeout(() => {
        page.style.setProperty('--covered', `${Math.max(0, window.innerHeight - view.height)}px`);
        // Turned on its side or back, the device has other heights, which say nothing about the keyboard.
        if (view.width !== width) up = false;
        else if (view.height < full - KEYBOARD_PX) up = true;
        else if (up) field.current?.blur();
      }, 250);
    };
    resized();
    view.addEventListener('resize', resized);
    return () => {
      clearTimeout(settled);
      view.removeEventListener('resize', resized);
      page.style.removeProperty('--covered');
    };
  }, [open]);

  const type = (keys: Press[]) => {
    const [first, ...rest] = keys;
    if (!first) return;
    if (control) {
      send(press('ControlLeft'), true);
      send(first);
      send(press('ControlLeft'), false);
      setControl(false);
    } else send(first);
    for (const key of rest) send(key);
  };
  const key = (name: ScreenKey) => {
    forget();
    type([press(name)]);
  };
  const changed = (composing: boolean) => {
    const after = field.current?.value ?? '';
    const keys = pressesFor(before.current, after);
    before.current = after;
    type(keys);
    // A field that is still being composed is left alone: the keyboard would lose its word. A letter with Ctrl is none.
    if (control || (!composing && (after.endsWith('\n') || !after.startsWith(KEPT)))) forget();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a press on a key leaves the focus, and so the keyboard, where it is.
    <div className="screen-keyboard" onMouseDown={(event) => event.preventDefault()}>
      <textarea
        ref={field}
        className="screen-typing"
        aria-label={t('screen.typeLabel')}
        tabIndex={-1}
        rows={1}
        defaultValue={KEPT}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        onFocus={() => {
          forget();
          setOpen(true);
          onOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
          setControl(false);
          onOpen(false);
        }}
        onInput={(event) => changed((event.nativeEvent as InputEvent).isComposing)}
        onCompositionEnd={() => changed(false)}
      />
      {open && (
        // The keys stand as on a keyboard, also in a right-to-left language.
        <div className="screen-keys" dir="ltr" role="toolbar" aria-label={t('screen.keys')}>
          <button type="button" className="button tonal" onClick={() => key('Escape')}>
            {CAPS.escape}
          </button>
          <button type="button" className="button tonal" onClick={() => key('Tab')}>
            {CAPS.tab}
          </button>
          <button type="button" className="button tonal" aria-pressed={control} onClick={() => setControl(!control)}>
            {CAPS.control}
          </button>
          {ARROWS.map(([name, label, Icon]) => (
            <button key={name} type="button" className="button tonal" aria-label={t(label)} onClick={() => key(name)}>
              <Icon size={18} aria-hidden="true" />
            </button>
          ))}
          <button
            type="button"
            className="button tonal"
            aria-label={t('screen.hideKeyboard')}
            onClick={() => field.current?.blur()}
          >
            <ChevronDown size={18} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
