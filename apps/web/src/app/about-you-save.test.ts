import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError, type api } from '../api';
import { startI18n } from '../i18n';
import { saveAboutYou } from './about-you-save';

beforeAll(() => startI18n(['en']));

const PATH = '/api/me/about-you';
const LINE =
  'About you changed while you were editing it, perhaps because you added a suggestion. Nothing was saved. Your text is still in the box: save again to replace About you with it.';

describe('saving About you', () => {
  it('sends the text the edit started from', async () => {
    const request = vi.fn(async () => undefined) as unknown as typeof api;
    const reread = vi.fn(async () => 'unused');
    expect(await saveAboutYou(PATH, 'I live in Jeddah.', 'I live in Riyadh.', reread, request)).toEqual({ ok: true });
    expect(request).toHaveBeenCalledWith('PUT', PATH, { aboutYou: 'I live in Jeddah.', before: 'I live in Riyadh.' });
    expect(reread).not.toHaveBeenCalled();
  });

  it('keeps the draft on a 409: the server’s line, and About you as it is now to start from', async () => {
    const request = vi.fn(async () => {
      throw new ApiError(LINE, 409);
    }) as unknown as typeof api;
    const saved = await saveAboutYou(PATH, 'My draft', 'Old', async () => 'Old\nI am vegetarian.', request);
    expect(saved).toEqual({ ok: false, line: LINE, before: 'Old\nI am vegetarian.' });
    // When About you cannot be read again, the edit keeps its starting text: the next Save is refused again.
    const unread = await saveAboutYou(
      PATH,
      'My draft',
      'Old',
      async () => {
        throw new Error('offline');
      },
      request,
    );
    expect(unread).toEqual({ ok: false, line: LINE });
  });

  it('gives any other failure’s line, without reading again', async () => {
    const reread = vi.fn(async () => 'unused');
    const request = vi.fn(async () => {
      throw new ApiError('Too long.', 400);
    }) as unknown as typeof api;
    expect(await saveAboutYou(PATH, 'x', '', reread, request)).toEqual({ ok: false, line: 'Too long.' });
    expect(reread).not.toHaveBeenCalled();
  });
});
