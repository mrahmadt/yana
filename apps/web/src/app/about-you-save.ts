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
