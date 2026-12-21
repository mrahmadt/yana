import { type KeyboardEvent, type RefObject, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMenuInView } from './command-menu';

// In the main assistant's chat, "@" at the start of a message names one of the space's other assistants: the server
// asks it with the rest of the message. While the name is being written, a list offers the names that fit.

export type Mentionable = { id: string; label: string; about: string };

// The assistants that a draft starting with "@" may go on to name; none once the message goes on after a name.
export function mentionOptions(draft: string, team: Mentionable[]): Mentionable[] {
  const text = draft.trimStart();
  if (!text.startsWith('@')) return [];
  const typed = text.slice(1).toLowerCase();
  return team.filter((member) => member.label.toLowerCase().startsWith(typed));
}

export function useMentionMenu(
  box: RefObject<HTMLTextAreaElement | null>,
  draft: string,
  setDraft: (text: string) => void,
  team: Mentionable[],
) {
  const { t } = useTranslation();
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(-1);
  const options = mentionOptions(draft, team);
  const visible = open && options.length > 0;
  const selected = visible ? options[index] : undefined;
  useMenuInView(list, visible, selected);

  function insert(member: Mentionable) {
    const text = `@${member.label} `;
    box.current?.focus();
    setIndex(-1);
    setOpen(false);
    setDraft(text);
    box.current?.setSelectionRange(text.length, text.length);
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!visible || event.nativeEvent.isComposing) return false;
    if (event.key === 'Escape') {
      setOpen(false);
      setIndex(-1);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const next = event.key === 'ArrowDown' ? index + 1 : Math.max(index, 0) - 1;
      setIndex((next + options.length) % options.length);
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      // A name half written is never sent: the chosen one, or the first that fits, goes in.
      const member = selected ?? options[0];
      if (member) insert(member);
    } else return false;
    event.preventDefault();
    return true;
  }

  return {
    visible,
    keyDown,
    change() {
      setIndex(-1);
      setOpen(true);
    },
    input: {
      onFocus: () => setOpen(true),
      onBlur: () => {
        setOpen(false);
        setIndex(-1);
      },
      'aria-autocomplete': visible ? ('list' as const) : undefined,
      'aria-controls': visible ? id : undefined,
      'aria-activedescendant': selected ? `${id}-${options.indexOf(selected)}` : undefined,
      'aria-describedby': visible ? `${id}-hint` : undefined,
    },
    menu: visible && (
      <>
        <span className="visually-hidden" id={`${id}-hint`}>
          {t('chat.mention.choose')}
        </span>
        <div className="menu command-list" ref={list} role="listbox" id={id} aria-label={t('chat.mention.title')}>
          {options.map((member, at) => (
            <button
              type="button"
              key={member.label}
              id={`${id}-${at}`}
              role="option"
              className="menu-item command-row"
              aria-selected={selected === member}
              tabIndex={-1}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => insert(member)}
            >
              <bdi className="label">{`@${member.label}`}</bdi>
              <span className="supporting mention-about" dir="auto">
                {member.about}
              </span>
            </button>
          ))}
        </div>
      </>
    ),
  };
}
