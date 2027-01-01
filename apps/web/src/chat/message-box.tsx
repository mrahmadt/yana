import {
  type AriaAttributes,
  type ClipboardEvent,
  type KeyboardEvent,
  type Ref,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from 'react';
import { dirOf } from './direction';
import { firstWord, type Mentionable, mentionPieces, type Piece } from './mentions';

// What the chat and its menus use of the box, as a textarea has it.
// On a phone or a tablet the keyboard's Return key makes a new line, as its Shift cannot be held for one: the Send
// button sends, and so does Ctrl or Cmd with Return on a real keyboard.
export const returnMakesLine = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

// What sends a message with a real keyboard, also where Enter makes a new line.
export const SEND_KEYS =
  typeof navigator !== 'undefined' && /Mac|iP/.test(navigator.platform) ? 'Cmd+Enter' : 'Ctrl+Enter';

export type MessageBoxHandle = {
  focus: () => void;
  // Where the caret is, or was when the box was left.
  readonly selectionStart: number;
  setSelectionRange: (from: number, to: number) => void;
};

type State = { text: string; caret: number };

// The box holds text, chips (one element for a name, whose text is the name as written) and line ends. A line end
// that closes the box is only there so that the browser shows the last line and the caret on it.
const isChip = (node: Node): node is HTMLElement => node instanceof HTMLElement && node.dataset.mention !== undefined;

// Stands beside a chip where there is no text, at the start or the end of a line: without it Safari and Chrome draw the
// caret, or move it, somewhere else. Only in the box: it is never part of the text.
const GUARD = '\uFEFF';
const withoutGuards = (text: string) => text.replaceAll(GUARD, '');

function read(nodes: Iterable<Node>): string {
  let text = '';
  for (const node of nodes) {
    if (node.nodeName === 'BR') text += '\n';
    else if (node.nodeType === Node.TEXT_NODE || isChip(node)) text += node.textContent ?? '';
    else text += read(node.childNodes);
  }
  return withoutGuards(text).replace(/\r\n?/g, '\n');
}

function textOf(root: HTMLElement): string {
  const nodes = [...root.childNodes];
  if (nodes.at(-1)?.nodeName === 'BR') nodes.pop();
  return read(nodes);
}

const chipAround = (node: Node | null | undefined) =>
  (node instanceof Element ? node : node?.parentElement)?.closest('[data-mention]') ?? null;

// The place in the text of a point in the box. Firefox puts the caret inside a chip: that is before it, or after it.
function placeOf(root: HTMLElement, node: Node, offset: number): number {
  const before = document.createRange();
  before.setStart(root, 0);
  before.setEnd(node, offset);
  const inside = chipAround(node);
  if (inside) {
    const start = document.createRange();
    start.setStartBefore(inside);
    start.setEnd(node, offset);
    if (start.toString() === '') before.setEndBefore(inside);
    else before.setEndAfter(inside);
  }
  return Math.min(read(before.cloneContents().childNodes).length, textOf(root).length);
}

function selected(root: HTMLElement): { from: number; to: number } | null {
  const selection = document.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  return {
    from: placeOf(root, range.startContainer, range.startOffset),
    to: placeOf(root, range.endContainer, range.endOffset),
  };
}

// Whether the caret is beside a chip, with no text there to write in.
function besideChip(root: HTMLElement): boolean {
  const node = document.getSelection()?.focusNode;
  return node === root || chipAround(node) !== null;
}

// The point in the box of a place in its text.
function pointAt(root: HTMLElement, place: number): [Node, number] {
  let left = place;
  for (const [index, node] of root.childNodes.entries()) {
    const length = node.nodeName === 'BR' ? 1 : read([node]).length;
    if (node.nodeType === Node.TEXT_NODE && left <= length) {
      // Past the guards that stand there.
      const words = node.textContent ?? '';
      let at = 0;
      for (let seen = 0; at < words.length && (seen < left || words[at] === GUARD); at++)
        if (words[at] !== GUARD) seen++;
      return [node, at];
    }
    if (left < length) return [root, index];
    left -= length;
  }
  const last = root.lastChild;
  return [root, root.childNodes.length - (last?.nodeName === 'BR' ? 1 : 0)];
}

function chip(text: string, member: Mentionable): HTMLElement {
  const element = document.createElement('span');
  element.className = 'mention-chip';
  element.contentEditable = 'false';
  element.dataset.mention = member.id;
  const pictures = document.createElement('span');
  pictures.className = 'mention-pictures';
  for (const src of member.pictures) {
    const image = document.createElement('img');
    image.src = src;
    image.alt = '';
    image.draggable = false;
    pictures.append(image);
  }
  const at = document.createElement('span');
  at.className = 'mention-at';
  at.textContent = '@';
  const [first, rest] = firstWord(text.slice(1));
  const beginning = document.createElement('span');
  beginning.className = 'mention-start';
  beginning.append(pictures, at, first);
  element.append(beginning, rest);
  return element;
}

// The pieces as the box holds them, with their guards.
function guarded(pieces: Piece[]): Piece[] {
  return pieces.flatMap((piece, index) => {
    const before = pieces[index - 1];
    const after = pieces[index + 1];
    if (piece.member) return !after || after.member ? [piece, { text: GUARD }] : [piece];
    const start = before?.member && piece.text.startsWith('\n') ? GUARD : '';
    const end = after?.member && piece.text.endsWith('\n') ? GUARD : '';
    return [{ text: start + piece.text + end }];
  });
}

// Whether the box shows the pieces already.
const shape = (pieces: Piece[]) => JSON.stringify(pieces.map(({ text, member }) => [text, member?.id ?? '']));
function shapeOf(root: HTMLElement): string {
  const pieces: [string, string][] = [];
  const nodes = [...root.childNodes];
  if (nodes.at(-1)?.nodeName === 'BR') nodes.pop();
  for (const node of nodes) {
    const id = isChip(node) ? (node.dataset.mention ?? '') : '';
    const last = pieces.at(-1);
    const text = node.nodeName === 'BR' ? '\n' : (node.textContent ?? '');
    if (!id && last && !last[1]) last[0] += text;
    else pieces.push([text, id]);
  }
  return JSON.stringify(pieces.filter(([text]) => text !== ''));
}

// The chat's message box: a text box in which a name after "@" is a chip with the assistant's picture. Its value is
// plain text, "@Nora …": the chips are only how the box shows the names in it. The browser edits the text; after each
// change the box reads the text back, and draws it again when a name became a chip or stopped being one.
export function MessageBox({
  ref,
  value: given,
  onChange,
  team,
  start,
  disabled,
  placeholder,
  oneLineHint,
  onFocus,
  onBlur,
  onKeyDown,
  onPaste,
  ...aria
}: {
  ref: Ref<MessageBoxHandle>;
  value: string;
  // `back`: the words came with Undo or Redo.
  onChange: (text: string, back?: boolean) => void;
  team: Mentionable[];
  // Only a name that starts the message is one.
  start: boolean;
  disabled: boolean;
  placeholder: string;
  oneLineHint: boolean;
  onFocus: () => void;
  onBlur: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  // Prevents the event to keep the clipboard's text out of the box.
  onPaste: (event: ClipboardEvent<HTMLElement>) => void;
} & AriaAttributes) {
  const value = withoutGuards(given);
  const element = useRef<HTMLDivElement>(null);
  const caret = useRef(value.length);
  const composing = useRef(false);
  const pressed = useRef(false);
  // What Undo goes back to, and Redo forward to: the box draws itself, which ends the browser's own list.
  const past = useRef<State[]>([]);
  const future = useRef<State[]>([]);
  const shown = useRef<State & { typed: number }>({ text: value, caret: value.length, typed: 0 });

  const focused = () => document.activeElement === element.current;

  function pieces(text: string): Piece[] {
    const root = element.current;
    // The name being written stays text until something follows it: it may go on ("@Nora" to "@Norah"). A chip that
    // is there stays one.
    const at = root && focused() ? (selected(root)?.to ?? null) : null;
    let place = 0;
    const chips = new Set<number>();
    for (const node of root?.childNodes ?? []) {
      if (isChip(node)) chips.add(place);
      place += read([node]).length;
    }
    let from = 0;
    const joined: Piece[] = [];
    for (const piece of mentionPieces(text, team, start)) {
      const open = piece.member && from + piece.text.length === at && !chips.has(from);
      const next = open ? { text: piece.text } : piece;
      const last = joined.at(-1);
      if (last && !last.member && !next.member) last.text += next.text;
      else joined.push({ ...next });
      from += piece.text.length;
    }
    return guarded(joined);
  }

  function select(from: number, to = from) {
    const root = element.current;
    if (!root) return;
    caret.current = from;
    if (!focused()) return;
    document.getSelection()?.setBaseAndExtent(...pointAt(root, from), ...pointAt(root, to));
    if (root.scrollHeight <= root.clientHeight) return;
    // The caret comes into view, as the browser does for what is typed.
    if (to === textOf(root).length) root.scrollTop = root.scrollHeight;
    else {
      const line = document.getSelection()?.getRangeAt(0).getBoundingClientRect();
      const box = root.getBoundingClientRect();
      if (!line?.height) return;
      if (line.bottom > box.bottom) root.scrollTop += line.bottom - box.bottom;
      else if (line.top < box.top) root.scrollTop -= box.top - line.top;
    }
  }

  function draw(now: Piece[]) {
    const top = element.current?.scrollTop ?? 0;
    element.current?.replaceChildren(
      ...now.map(({ text, member }) => (member ? chip(text, member) : document.createTextNode(text))),
      document.createElement('br'),
    );
    if (element.current) element.current.scrollTop = top;
  }

  function show(text: string, at: number) {
    draw(pieces(text));
    select(at);
  }

  // Keeps the state before a change for Undo: letters typed one after the other are one step, up to a space.
  function keep(text: string, at: number) {
    const before = shown.current;
    if (text === before.text) return;
    const now = Date.now();
    const letter = text.length === before.text.length + 1 && !/\s/u.test(text.charAt(at - 1));
    if (!(letter && now - before.typed < 1000)) past.current.push({ text: before.text, caret: before.caret });
    future.current = [];
    shown.current = { text, caret: at, typed: letter ? now : 0 };
  }

  // Puts `text` in place of a part of the box's text.
  function splice(from: number, to: number, text: string) {
    const root = element.current;
    if (!root) return;
    const old = textOf(root);
    const next = old.slice(0, from) + text + old.slice(to);
    const at = from + text.length;
    keep(next, at);
    show(next, at);
    onChange(next);
  }

  function step(from: State[], to: State[]) {
    const state = from.pop();
    if (!state) return;
    to.push({ text: shown.current.text, caret: shown.current.caret });
    shown.current = { ...state, typed: 0 };
    show(state.text, state.caret);
    onChange(state.text, true);
  }
  const undo = () => step(past.current, future.current);
  const redo = () => step(future.current, past.current);

  // The browser changed the box: its text is read, and its chips follow.
  function changed() {
    const root = element.current;
    if (!root) return;
    const text = textOf(root);
    const at = selected(root)?.to ?? text.length;
    caret.current = at;
    if (!composing.current) {
      keep(text, at);
      if (shapeOf(root) !== shape(pieces(text)) || root.lastChild?.nodeName !== 'BR') show(text, at);
    }
    if (text !== value) onChange(text);
  }

  // The words changed from outside the box (a name chosen, a message sent), or the assistants did.
  useLayoutEffect(() => {
    const root = element.current;
    if (!root) return;
    if (textOf(root) !== value) {
      composing.current = false;
      if (value === '') {
        past.current = [];
        future.current = [];
        shown.current = { text: '', caret: 0, typed: 0 };
      } else keep(value, value.length);
      show(value, value.length);
    } else if (!composing.current && (shapeOf(root) !== shape(pieces(value)) || !root.lastChild)) {
      const at = selected(root)?.to ?? caret.current;
      draw(pieces(value));
      select(at);
    }
  });

  useImperativeHandle(ref, () => ({
    focus() {
      if (focused()) return;
      element.current?.focus();
      select(caret.current);
    },
    get selectionStart() {
      return caret.current;
    },
    setSelectionRange(from, to) {
      select(from, to);
      shown.current.caret = to;
    },
  }));

  // React has no event for these as the browser sends them.
  const before = useRef<(event: InputEvent) => void>(() => {});
  before.current = (event) => {
    const root = element.current;
    const range = root && selected(root);
    if (!range || !event.cancelable || composing.current) return;
    const type = event.inputType;
    if (type === 'historyUndo' || type === 'historyRedo') {
      event.preventDefault();
      (type === 'historyUndo' ? undo : redo)();
    } else if (type === 'insertLineBreak' || type === 'insertParagraph') {
      event.preventDefault();
      splice(range.from, range.to, '\n');
    } else if (type === 'insertText' && event.data && besideChip(root)) {
      // Firefox writes nothing there.
      event.preventDefault();
      splice(range.from, range.to, event.data);
    } else if (/^delete(Content|Word)(Backward|Forward)$/.test(type) && range.from === range.to) {
      // A chip goes whole, and a line end before or after one goes, in every browser.
      const back = type.endsWith('Backward');
      const next = back ? range.from - 1 : range.from;
      const text = textOf(root);
      if (text.charAt(next) === '\n') {
        event.preventDefault();
        splice(next, next + 1, '');
        return;
      }
      // A word's delete takes the spaces up to the chip too: Firefox would go on to the word past it.
      const near = back ? text.slice(0, range.from).match(/[^\S\n]*$/) : text.slice(range.from).match(/^[^\S\n]*/);
      const spaces = type.startsWith('deleteWord') ? (near?.[0].length ?? 0) : 0;
      const edge = back ? range.from - spaces : range.from + spaces;
      let place = 0;
      for (const node of root.childNodes) {
        const end = place + read([node]).length;
        if (isChip(node) && edge === (back ? end : place)) {
          event.preventDefault();
          splice(back ? place : range.from, back ? range.from : end, '');
          return;
        }
        place = end;
      }
    }
  };
  useEffect(() => {
    const root = element.current;
    if (!root) return;
    const listen = (event: InputEvent) => before.current(event);
    const moved = () => {
      const range = selected(root);
      if (!range || document.activeElement !== root) return;
      caret.current = range.to;
      shown.current.caret = range.to;
    };
    root.addEventListener('beforeinput', listen);
    document.addEventListener('selectionchange', moved);
    return () => {
      root.removeEventListener('beforeinput', listen);
      document.removeEventListener('selectionchange', moved);
    };
  }, []);

  function copy(event: ClipboardEvent<HTMLElement>, cut: boolean) {
    const range = element.current && selected(element.current);
    if (!range || range.from === range.to) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', value.slice(range.from, range.to));
    if (cut) splice(range.from, range.to, '');
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: a textarea cannot show a picture in its text.
    <div
      {...aria}
      ref={element}
      role="textbox"
      aria-multiline="true"
      aria-disabled={disabled || undefined}
      aria-placeholder={placeholder}
      tabIndex={disabled ? -1 : 0}
      className={`message-box ${oneLineHint ? 'hint-one-line' : ''}`}
      contentEditable={disabled ? false : 'plaintext-only'}
      suppressContentEditableWarning
      enterKeyHint={returnMakesLine() ? 'enter' : 'send'}
      data-placeholder={value === '' ? placeholder : undefined}
      // As the bubble will show it: by the script that most of its words are in.
      dir={value === '' ? undefined : dirOf(value)}
      onPointerDown={() => {
        pressed.current = true;
      }}
      onFocus={() => {
        // The keyboard came to the box: the caret is where it was.
        if (!pressed.current) select(caret.current);
        pressed.current = false;
        onFocus();
      }}
      onBlur={() => {
        pressed.current = false;
        onBlur();
      }}
      onInput={changed}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
        changed();
      }}
      onKeyDown={(event) => {
        const key = event.key.toLowerCase();
        if ((event.metaKey || event.ctrlKey) && !event.altKey && (key === 'z' || key === 'y')) {
          event.preventDefault();
          (key === 'y' || event.shiftKey ? redo : undo)();
          return;
        }
        onKeyDown(event);
      }}
      onCopy={(event) => copy(event, false)}
      onCut={(event) => copy(event, true)}
      onPaste={(event) => {
        onPaste(event);
        const range = element.current && selected(element.current);
        if (event.defaultPrevented || !range) return;
        event.preventDefault();
        const text = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
        if (text) splice(range.from, range.to, text);
      }}
    />
  );
}
