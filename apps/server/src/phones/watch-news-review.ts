import { looksLikeSecret, requestOf, type ToolCall } from '@app/contracts';
import type { approvals } from '../db/schema';

type Saved = Pick<typeof approvals.$inferSelect, 'id' | 'callId' | 'tool' | 'action' | 'detail'> & {
  sensitive: boolean;
};

// Only these built-in cards describe the whole action without a credential, a payment or a warning.
// A plugin's choice of name and argument labels cannot establish that, even on a short card.
export function watchRequest(tools: ToolCall[], saved: Saved) {
  if (saved.sensitive || (saved.tool !== 'place_delete' && saved.tool !== 'practice_action')) return null;
  const call = tools.find((tool) => tool.status === 'waiting');
  if (!call?.approval) return null;
  const card = call.approval;
  if (
    card.vaultUse ||
    call.id !== saved.callId ||
    call.name !== saved.tool ||
    card.id !== saved.id ||
    card.action !== saved.action ||
    (card.detail ?? null) !== saved.detail
  )
    return null;
  // Apply the phone's single-card, plain-fields and whole-text limits too.
  const request = requestOf(tools);
  return request && !looksLikeSecret(request.text) ? request : null;
}
