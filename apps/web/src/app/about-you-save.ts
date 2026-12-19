import { ApiError, api, errorText } from '../api';

export type AboutYouSaved = { ok: true } | { ok: false; line: string; before?: string };

// Saves About you, naming the text that the person's edit (or a Help me write draft) started from. When About you changed
// meanwhile, as when a suggestion was added from a chat, the server refuses (409) and nothing is saved: the person's
// text stays in the box with the server's line, and the edit now starts from About you as it is, so that a second Save
// replaces it knowingly. `before` is that text, or none when it could not be read again.
export async function saveAboutYou(
  path: string,
  aboutYou: string,
  before: string,
  reread: () => Promise<string | undefined>,
  request: typeof api = api,
): Promise<AboutYouSaved> {
  try {
    await request('PUT', path, { aboutYou, before });
    return { ok: true };
  } catch (cause) {
    if (!(cause instanceof ApiError && cause.status === 409)) return { ok: false, line: errorText(cause) };
    const now = await reread().catch(() => undefined);
    return { ok: false, line: cause.message, ...(now !== undefined && { before: now }) };
  }
}

// The box of the About you page: the person's text (none while it shows About you as saved), the text it was started
// from, and the text before a Help me write draft (for Undo). The starting text is taken when the person first types,
// or when Help me write begins, since its draft is written from what the box showed then; `saved` is About you as the
// page last read it.
export type AboutYouEdit = { text: string | null; base: string | null; undo: string | null };
export type AboutYouEditAction =
  | { type: 'type'; value: string; saved: string }
  | { type: 'help'; saved: string }
  | { type: 'cancelHelp' }
  | { type: 'use'; draft: string; saved: string }
  | { type: 'undo' }
  | { type: 'saved' }
  | { type: 'refused'; now?: string };

export const NO_EDIT: AboutYouEdit = { text: null, base: null, undo: null };

export function aboutYouEdit(state: AboutYouEdit, action: AboutYouEditAction): AboutYouEdit {
  switch (action.type) {
    case 'type':
      return { text: action.value, base: state.base ?? action.saved, undo: null };
    case 'help':
      return { ...state, base: state.base ?? action.saved };
    case 'cancelHelp':
      // Nothing written yet: the next edit starts from About you as it is then.
      return state.text === null ? NO_EDIT : state;
    case 'use':
      return { text: action.draft, base: state.base ?? action.saved, undo: state.text ?? action.saved };
    case 'undo':
      return state.undo === null ? state : { ...state, text: state.undo, undo: null };
    case 'saved':
      return NO_EDIT;
    case 'refused':
      // The text stays; after a 409, it starts from About you as it is now, so that a second Save replaces it.
      return action.now === undefined ? state : { ...state, base: action.now };
  }
}
