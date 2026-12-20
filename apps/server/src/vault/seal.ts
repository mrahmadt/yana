import type { SecretBox } from '../secret-box';

// A vault value is sealed together with its item's id. Opened under another id, as after a copy of the sealed text to
// another row, it is refused.
export function sealValue(box: SecretBox, itemId: string, value: string): string {
  return box.sealJson({ item: itemId, value });
}

export function openValue(box: SecretBox, itemId: string, sealed: string): string {
  const opened = box.openJson<{ item?: unknown; value?: unknown }>(sealed);
  if (opened.item !== itemId || typeof opened.value !== 'string') throw new Error('This value belongs to another item');
  return opened.value;
}
