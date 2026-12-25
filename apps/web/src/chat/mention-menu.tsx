import { type KeyboardEvent, type RefObject, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMenuInView } from './command-menu';
import { MentionPictures } from './mention-chip';
import type { Mentionable } from './mentions';
import type { MessageBoxHandle } from './message-box';

// In the main assistant's chat, "@" at the start of a message names one of the space's other assistants: the server
// asks it with the rest of the message. In a group's chat, "@" anywhere in the message names a member, which answers.
// While the name is being written, a list offers the names that fit.

// The assistants that a draft starting with "@" may go on to name; none once the message goes on after a name.
export function mentionOptions(draft: string, team: Mentionable[]): Mentionable[] {
  const text = draft.trimStart();
  if (!text.startsWith('@')) return [];
  const typed = text.slice(1).toLowerCase();
  return team.filter((member) => member.label.toLowerCase().startsWith(typed));
}

// In a group's chat: the name being written, which ends at the caret. Where its "@" is, and the members it may go on
// to name; null when the caret is not in a name, as after an address ("me@…") or once a name is followed by more,
// and when the name is written in full and can be no other: Enter then sends the message.
export function mentionAt(
  draft: string,
  caret: number,
  team: Mentionable[],
): { at: number; options: Mentionable[] } | null {
  const before = draft.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at === -1 || /[\p{L}\p{N}_.+-]/u.test(before.charAt(at - 1))) return null;
  const typed = before.slice(at + 1).toLowerCase();
  const options = typed.includes('\n') ? [] : team.filter((member) => member.label.toLowerCase().startsWith(typed));
  if (options.length === 0 || (options.length === 1 && options[0]?.label.toLowerCase() === typed)) return null;
  return { at, options };
}

// `anywhere`: a group's chat, where a name may stand anywhere in the message.
export function useMentionMenu(
  box: RefObject<MessageBoxHandle | null>,
  draft: string,
  setDraft: (text: string) => void,
  team: Mentionable[],
  anywhere = false,
) {
  const { t } = useTranslation();
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(-1);
  // Where the caret was when the text last changed.
  const [caret, setCaret] = useState(0);
  const end = Math.min(caret, draft.length);
  const near = anywhere ? mentionAt(draft, end, team) : null;
  const options = anywhere ? (near?.options ?? []) : mentionOptions(draft, team);
  const visible = open && options.length > 0;
  const selected = visible ? options[index] : undefined;
  useMenuInView(list, visible, selected);
  // Where the caret goes after a name went in, once the box has the new text.
  const place = useRef<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the text changes.
  useLayoutEffect(() => {
    if (place.current === null) return;
    box.current?.setSelectionRange(place.current, place.current);
    place.current = null;
  }, [draft]);

  function insert(member: Mentionable) {
    box.current?.focus();
    setIndex(-1);
    setOpen(false);
    if (near) {
      // The name takes the place of what was written of it; the rest of the message stays.
      const after = near.at + member.label.length + 2;
      const next = `${draft.slice(0, near.at)}@${member.label} ${draft.slice(end).replace(/^ /, '')}`;
      setCaret(after);
      // The same text draws nothing again: the caret moves now.
      if (next === draft) box.current?.setSelectionRange(after, after);
      else place.current = after;
      setDraft(next);
      return;
    }
    const text = `@${member.label} `;
    setDraft(text);
    box.current?.setSelectionRange(text.length, text.length);
  }

  function keyDown(event: KeyboardEvent<HTMLElement>): boolean {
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
      setCaret(box.current?.selectionStart ?? Number.MAX_SAFE_INTEGER);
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
              className="menu-item command-row mention-row"
              aria-selected={selected === member}
              tabIndex={-1}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => insert(member)}
            >
              <MentionPictures member={member} />
              <bdi className="mention-name">{member.label}</bdi>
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
