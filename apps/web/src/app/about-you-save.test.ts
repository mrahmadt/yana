import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError, type api } from '../api';
import { startI18n } from '../i18n';
import { type AboutYouEditAction, aboutYouEdit, NO_EDIT, saveAboutYou } from './about-you-save';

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

describe('the box', () => {
  const run = (...actions: AboutYouEditAction[]) => actions.reduce(aboutYouEdit, NO_EDIT);

  it('starts a Help me write draft from About you as it was when Help began, not when the draft is used', () => {
    // As reproduced in a browser: Help begins, a suggestion is added in a chat, then the draft is used and saved.
    const state = run(
      { type: 'help', saved: 'My name is Omar.' },
      { type: 'use', draft: 'My name is Omar. I am a pharmacist.', saved: 'My name is Omar.\nI am vegetarian.' },
    );
    expect(state).toEqual({
      text: 'My name is Omar. I am a pharmacist.',
      base: 'My name is Omar.',
      undo: 'My name is Omar.\nI am vegetarian.',
    });
  });

  it('starts typed text from About you when typing began, and keeps that start through more typing and a draft', () => {
    const state = run(
      { type: 'type', value: 'A', saved: 'Old' },
      { type: 'type', value: 'AB', saved: 'Old and new' },
      { type: 'help', saved: 'Old and new' },
      { type: 'use', draft: 'Draft', saved: 'Old and newer' },
    );
    expect(state).toEqual({ text: 'Draft', base: 'Old', undo: 'AB' });
    expect(aboutYouEdit(state, { type: 'undo' })).toEqual({ text: 'AB', base: 'Old', undo: null });
  });

  it('forgets the start when Help is cancelled before anything was written', () => {
    expect(run({ type: 'help', saved: 'Old' }, { type: 'cancelHelp' })).toEqual(NO_EDIT);
    expect(
      run({ type: 'type', value: 'A', saved: 'Old' }, { type: 'help', saved: 'Old' }, { type: 'cancelHelp' }),
    ).toEqual({ text: 'A', base: 'Old', undo: null });
  });

  it('keeps the draft on a refused save, starting it from About you as it is now; a save clears the box', () => {
    const drafted = run({ type: 'help', saved: 'Old' }, { type: 'use', draft: 'Draft', saved: 'Old' });
    expect(aboutYouEdit(drafted, { type: 'refused', now: 'Old\nI am vegetarian.' })).toEqual({
      text: 'Draft',
      base: 'Old\nI am vegetarian.',
      undo: 'Old',
    });
    expect(aboutYouEdit(drafted, { type: 'refused' })).toBe(drafted);
    expect(aboutYouEdit(drafted, { type: 'saved' })).toEqual(NO_EDIT);
  });
});
