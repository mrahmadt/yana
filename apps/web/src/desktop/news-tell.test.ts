import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startI18n } from '../i18n';
import { type ShellNote, tellNews } from './news';

function stage(focused: boolean, clicked: boolean) {
  const notes: ShellNote[] = [];
  const pushState = vi.fn();
  const dispatchEvent = vi.fn();
  vi.stubGlobal('window', {
    yanaShell: {
      notify: (note: ShellNote) => {
        notes.push(note);
        return Promise.resolve(clicked);
      },
    },
    history: { pushState },
    dispatchEvent,
  });
  vi.stubGlobal('document', { hasFocus: () => focused });
  vi.stubGlobal('PopStateEvent', class extends Event {});
  return { notes, pushState, dispatchEvent };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('tellNews', () => {
  beforeAll(() => startI18n(['en']));
  afterEach(() => vi.unstubAllGlobals());

  it('asks Yana Desktop to tell, and opens the chat when the notification is clicked', async () => {
    const { notes, pushState, dispatchEvent } = stage(false, true);
    tellNews({ assistantId: 'a1', spaceId: 's1', name: 'Nora', news: 'replied', text: '**Done.**' });
    await flush();
    expect(notes).toEqual([{ title: 'Nora replied', body: 'Done.', tag: 'yana-a1', silent: true }]);
    expect(pushState).toHaveBeenCalledWith(null, '', '/s/s1/a/a1');
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it('is not silent when the person is needed, and stays put when not clicked', async () => {
    const { notes, pushState } = stage(false, false);
    tellNews({ assistantId: 'a1', spaceId: 's1', name: null, news: 'needs-you' });
    await flush();
    expect(notes[0]).toMatchObject({ title: 'Your assistant needs you', silent: false });
    expect(pushState).not.toHaveBeenCalled();
  });

  it('tells nothing of a kind that the person turned off', async () => {
    const { notes } = stage(false, false);
    tellNews({ assistantId: 'a1', spaceId: 's1', name: 'Nora', news: 'replied', text: 'Done.' }, ['replied']);
    tellNews({ assistantId: 'a1', spaceId: 's1', name: 'Nora', news: 'needs-you' }, ['replied']);
    await flush();
    expect(notes).toMatchObject([{ title: 'Nora needs you' }]);
  });

  it('names the group, keeps one notification for each, and opens its chat', async () => {
    const { notes, pushState } = stage(false, true);
    const group = { id: 'g1', name: 'Trip planning' };
    tellNews({ assistantId: 'a1', spaceId: 's1', name: 'Nora', group, news: 'replied', text: 'Done.' });
    tellNews({ assistantId: 'a2', spaceId: 's1', name: 'Travel', group, news: 'needs-you' });
    tellNews({ assistantId: null, spaceId: 's1', name: null, group: { id: 'g1', name: null }, news: 'couldnt-finish' });
    await flush();
    expect(notes).toMatchObject([
      { title: 'Nora replied in Trip planning', body: 'Done.', tag: 'yana-group-g1', silent: true },
      { title: 'Travel needs you in Trip planning', tag: 'yana-group-g1', silent: false },
      { title: 'Your assistant couldn’t finish in a group', tag: 'yana-group-g1', silent: false },
    ]);
    expect(pushState).toHaveBeenCalledWith(null, '', '/s/s1/g/g1');
  });

  it('says that an assistant waits after its background jobs, and opens its chat', async () => {
    const { notes, pushState } = stage(false, true);
    tellNews({ assistantId: 'a1', spaceId: 's1', name: 'Nora', news: 'waiting' });
    await flush();
    const body = 'A background job ended. Write to continue.';
    expect(notes).toEqual([{ title: 'Nora is waiting for you', body, tag: 'yana-a1', silent: false }]);
    expect(pushState).toHaveBeenCalledWith(null, '', '/s/s1/a/a1');
  });

  it('tells a reminder and a routine’s result with their text', async () => {
    const { notes } = stage(false, false);
    tellNews({ assistantId: 'a1', spaceId: 's1', name: 'Nora', news: 'reminder', text: 'Buy milk', messageId: 'm1' });
    tellNews({ assistantId: 'a1', spaceId: 's1', name: 'Nora', news: 'result', text: '**$449** now', messageId: 'm2' });
    await flush();
    expect(notes).toEqual([
      { title: 'Reminder from Nora', body: 'Buy milk', tag: 'yana-m1', silent: false },
      { title: 'Result from Nora', body: '$449 now', tag: 'yana-m2', silent: false },
    ]);
  });

  it('sends the assistant’s picture as a small PNG, and tells without it when it cannot be drawn', async () => {
    const { notes } = stage(false, false);
    const canvas = { getContext: () => ({ drawImage: () => {} }), toDataURL: () => 'data:image/png;base64,AAAA' };
    vi.stubGlobal('document', { hasFocus: () => false, createElement: () => canvas });
    vi.stubGlobal(
      'Image',
      class {
        onload = () => {};
        onerror = () => {};
        set src(value: string) {
          queueMicrotask(value === 'broken' ? this.onerror : this.onload);
        }
      },
    );
    const nora = { assistantId: 'a1', spaceId: 's1', name: 'Nora', news: 'waiting' } as const;
    await tellNews({ ...nora, picture: 'kite.svg' });
    await tellNews({ ...nora, picture: 'broken' });
    expect(notes.map(({ icon }) => icon)).toEqual(['data:image/png;base64,AAAA', undefined]);
  });

  it('tells nothing while Yana is in front, or outside Yana Desktop', () => {
    const { notes } = stage(true, false);
    tellNews({ assistantId: 'a1', spaceId: 's1', name: 'Nora', news: 'replied', text: 'x' });
    expect(notes).toEqual([]);
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { hasFocus: () => false });
    expect(() => tellNews({ assistantId: 'a1', spaceId: 's1', name: 'Nora', news: 'replied' })).not.toThrow();
  });
});
