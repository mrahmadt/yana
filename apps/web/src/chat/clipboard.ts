// Copies text for the person. The browser's clipboard is there only on HTTPS and localhost, and Yana on a home network
// is often reached over plain HTTP, so a selection copied with execCommand stands in for it. Resolves to whether the
// text was copied. Ported from the archive (`apps/web/src/lib/clipboard.ts`).
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Refused, as when the page is not focused: the selection may still work.
  }
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  area.tabIndex = -1;
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.opacity = '0';
  // An open dialog keeps the focus inside it, so the text goes there.
  const dialogs = document.querySelectorAll('dialog[open]');
  (dialogs[dialogs.length - 1] ?? document.body).append(area);
  try {
    area.focus();
    area.select();
    return document.activeElement === area && document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
    focused?.focus();
  }
}

// Copies a reply with its formatting beside its Markdown: Mail and documents paste the formatting, a plain box the
// Markdown. The `html` comes from this page's own rendering of the reply (reply-html.ts). Over plain HTTP a hidden
// selection of that rendering stands in, whose plain text is then the words as read. Falls back to the text alone.
export async function copyRich(html: string, text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        }),
      ]);
      return true;
    }
  } catch {
    // Refused, as when the page is not focused: the selection may still work.
  }
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const holder = document.createElement('div');
  holder.setAttribute('contenteditable', 'true');
  holder.setAttribute('aria-hidden', 'true');
  holder.tabIndex = -1;
  holder.style.position = 'fixed';
  holder.style.top = '0';
  holder.style.opacity = '0';
  holder.innerHTML = html;
  const dialogs = document.querySelectorAll('dialog[open]');
  (dialogs[dialogs.length - 1] ?? document.body).append(holder);
  try {
    const range = document.createRange();
    range.selectNodeContents(holder);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    holder.focus();
    if (document.execCommand('copy')) return true;
  } catch {
    // The selection was refused: the plain text below may still copy.
  } finally {
    getSelection()?.removeAllRanges();
    holder.remove();
    focused?.focus();
  }
  return copyText(text);
}
