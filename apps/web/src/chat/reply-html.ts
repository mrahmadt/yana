// A reply as formatted text for the clipboard, from what the page already shows: its written pieces (`.markdown`),
// without the page's own controls. Mail and documents paste the formatting; plain targets get the Markdown itself.

// What is a control or a hint of this page, not part of what was written.
const NOT_CONTENT = 'button, svg, input, [role="status"], .visually-hidden, .link-destination';

export function replyHtml(message: Element): string | null {
  const pieces = message.querySelectorAll('.markdown');
  if (pieces.length === 0) return null;
  const whole = document.createElement('div');
  for (const piece of pieces) {
    const copy = piece.cloneNode(true) as Element;
    for (const control of copy.querySelectorAll(NOT_CONTENT)) {
      // A checkbox of a task list stays readable as its state.
      if (control instanceof HTMLInputElement && control.type === 'checkbox')
        control.replaceWith(control.checked ? '☑ ' : '☐ ');
      else control.remove();
    }
    whole.append(...copy.childNodes);
  }
  return whole.innerHTML;
}
