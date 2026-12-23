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
