// A last line of defence behind the instructions that tell the model never to save secrets: text that plainly carries a
// password, PIN, code or key is refused before it reaches memory. The check lives in contracts, where the message box
// uses it too.
export { looksLikeSecret } from '@app/contracts';

// What the model is told when a save is refused for this reason.
export const SECRET_REFUSED =
  'secrets such as passwords, PINs, codes and keys are never saved to memory, so nothing was saved. Tell the person that it was not saved, and do not repeat the secret';
