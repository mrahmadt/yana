import { type KeyboardEvent, type RefObject, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type Command, commandDraft } from './commands';

// The picker and /help describe the same actions, including which one sends chat text to AI.
export function CommandDescription({ command }: { command: Command }) {
  const { t } = useTranslation();
  return (
    <>
      <bdi dir="ltr" className="label">{`/${command}`}</bdi>
      <span className="supporting command-description">{t(`chat.commands.descriptions.${command}`)}</span>
      {command === 'compact' && <span className="badge">{t('chat.commands.usesAI')}</span>}
    </>
  );
}

// Focus stays in the message box. Only an explicit selection (arrows or a tap) or a full command runs an action.
export function useCommandMenu(
  box: RefObject<HTMLTextAreaElement | null>,
  draft: string,
  setDraft: (text: string) => void,
  disabled: (command: Command | null) => boolean,
  run: (command: Command, argument: string) => void,
) {
  const { t } = useTranslation();
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(-1);
  const match = commandDraft(draft);
  const options = match?.options ?? [];
  const visible = open && options.length > 0;
  const selected = visible ? options[index] : undefined;
  // A phone's keyboard can pan the visible area without shrinking the page. Keep the top of the picker in view.
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const menu = list.current;
    if (!visible || !menu || !viewport) return;
    const fit = () => {
      // On iOS the rect already moves with the keyboard's pan; subtracting the offset again hides the list.
      const available = Math.min(menu.getBoundingClientRect().bottom, viewport.height);
      menu.style.setProperty('--command-room', `${available}px`);
    };
    fit();
    viewport.addEventListener('resize', fit);
    viewport.addEventListener('scroll', fit);
    window.addEventListener('scroll', fit);
    return () => {
      viewport.removeEventListener('resize', fit);
      viewport.removeEventListener('scroll', fit);
      window.removeEventListener('scroll', fit);
    };
  }, [visible]);

  useLayoutEffect(() => {
    if (selected) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  function change(text: string) {
    setDraft(text);
    setIndex(-1);
    setOpen(true);
  }

  function submit(picked?: Command) {
    if (!match) return;
    const command = picked ?? selected ?? match.command;
    if (disabled(command)) return;
    box.current?.focus();
    if (!command) {
      // Enter on /co completes the name. It takes another Enter to spend a model call.
      if (options.length === 1) change(`/${options[0]}`);
      else setOpen(true);
      return;
    }
    if (command === 'find' && !match.argument) {
      change('/find ');
      return;
    }
    setIndex(-1);
    setOpen(false);
    setDraft('');
    run(command, match.argument);
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!match || event.nativeEvent.isComposing) return false;
    if (event.key === 'Escape' && visible) {
      setOpen(false);
      setIndex(-1);
    } else if (options.length && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      setOpen(true);
      const next = event.key === 'ArrowDown' ? index + 1 : Math.max(index, 0) - 1;
      setIndex((next + options.length) % options.length);
    } else return false;
    event.preventDefault();
    return true;
  }

  const hint = visible ? t('chat.commands.choose') : null;
  const needsText = match?.command === 'find' && !match.argument && !options.length;
  const error = match && !match.command && !options.length ? t('chat.commands.unknown') : null;
  return {
    isCommand: match !== null,
    disabled: disabled(selected ?? match?.command ?? null),
    keyDown,
    change,
    submit,
    error,
    hint: needsText ? t('chat.commands.findHint') : null,
    input: {
      onFocus: () => setOpen(true),
      onBlur: () => {
        setOpen(false);
        setIndex(-1);
      },
      'aria-autocomplete': visible ? ('list' as const) : undefined,
      'aria-controls': visible ? id : undefined,
      'aria-activedescendant': selected ? `${id}-${selected}` : undefined,
      'aria-describedby': hint ? `${id}-hint` : undefined,
      'aria-invalid': error ? true : undefined,
    },
    menu: visible && (
      <>
        <span className="visually-hidden" id={`${id}-hint`}>
          {hint}
        </span>
        <div className="menu command-list" ref={list} role="listbox" id={id} aria-label={t('chat.commands.title')}>
          {options.map((command) => (
            <button
              type="button"
              key={command}
              id={`${id}-${command}`}
              role="option"
              className={`menu-item command-row ${command === 'reset-messages' ? 'danger' : ''}`}
              aria-selected={selected === command}
              tabIndex={-1}
              disabled={disabled(command)}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => submit(command)}
            >
              <CommandDescription command={command} />
            </button>
          ))}
        </div>
      </>
    ),
  };
}
