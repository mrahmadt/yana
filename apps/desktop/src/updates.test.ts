import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUpdates, type UpdateShell } from './updates';

const DAY = 24 * 60 * 60 * 1000;

function setup(answers: number[], over: Partial<UpdateShell> = {}) {
  const asked: string[] = [];
  const state = { visible: true, remindAt: null as string | null };
  const shell = {
    version: '1.0.0',
    check: vi.fn(async (): Promise<string | null> => '1.1.0'),
    download: vi.fn(async () => {}),
    restart: vi.fn(),
    ask: vi.fn(async ({ message, buttons }: { message: string; buttons: string[] }) => {
      asked.push(message);
      return answers.shift() ?? buttons.length - 1;
    }),
    visible: () => state.visible,
    showWindow: vi.fn(() => {
      state.visible = true;
    }),
    openNotes: vi.fn(),
    remindAt: () => state.remindAt,
    setRemindAt: (time: string) => {
      state.remindAt = time;
    },
    changed: vi.fn(),
    ...over,
  };
  return { shell, asked, state, updates: createUpdates(shell) };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('updates', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('downloads and restarts only when the person says so', async () => {
    const { shell, asked, updates } = setup([0, 0]);
    updates.start();
    await settle();
    expect(asked).toEqual(['Yana Desktop 1.1.0 is available', 'Yana Desktop 1.1.0 is ready']);
    expect(shell.download).toHaveBeenCalledOnce();
    expect(shell.restart).toHaveBeenCalledOnce();
  });

  it('keeps a downloaded update in the menu after Later', async () => {
    const { shell, updates } = setup([0, 1]);
    updates.start();
    await settle();
    expect(shell.restart).not.toHaveBeenCalled();
    expect(updates.item().label).toBe('Restart to update to 1.1.0…');
  });

  it('shows the notes and asks again', async () => {
    const { shell, asked, updates } = setup([1, 2]);
    updates.start();
    await settle();
    expect(shell.openNotes).toHaveBeenCalledWith('1.1.0');
    expect(asked).toHaveLength(2);
    expect(shell.download).not.toHaveBeenCalled();
  });

  it('is quiet for a week after Remind me in a week, but stays in the menu', async () => {
    const { asked, updates } = setup([2]);
    updates.start();
    await settle();
    await vi.advanceTimersByTimeAsync(6 * DAY);
    expect(asked).toHaveLength(1);
    expect(updates.item().label).toBe('Update to 1.1.0…');
    await vi.advanceTimersByTimeAsync(2 * DAY);
    expect(asked.length).toBeGreaterThan(1);
  });

  it('waits with the question until the window is open', async () => {
    const { asked, state, updates } = setup([2]);
    state.visible = false;
    updates.start();
    await settle();
    expect(asked).toEqual([]);
    state.visible = true;
    updates.seen();
    await settle();
    expect(asked).toEqual(['Yana Desktop 1.1.0 is available']);
  });

  it('asks once when the question stays open for days', async () => {
    let answer: (button: number) => void = () => {};
    const ask = vi.fn(() => new Promise<number>((resolve) => (answer = resolve)));
    const { updates } = setup([], { ask });
    updates.start();
    await vi.advanceTimersByTimeAsync(3 * DAY);
    answer(2);
    await settle();
    expect(ask).toHaveBeenCalledOnce();
  });

  it('says that a check failed only when the person asked for it', async () => {
    const { asked, updates } = setup([], { check: () => Promise.reject(new Error('offline')) });
    updates.start();
    await settle();
    expect(asked).toEqual([]);
    updates.item().click();
    await settle();
    expect(asked).toEqual(['Yana could not check for a new version']);
  });

  it('tries again an hour after a daily check that failed', async () => {
    const check = vi.fn(async (): Promise<string | null> => '1.1.0').mockRejectedValueOnce(new Error('offline'));
    const { asked, updates } = setup([2], { check });
    updates.start();
    await settle();
    expect(asked).toEqual([]);
    await vi.advanceTimersByTimeAsync(DAY / 24);
    expect(asked).toEqual(['Yana Desktop 1.1.0 is available']);
  });

  it('answers once when the person clicks twice', async () => {
    const { asked, updates } = setup([], { check: async () => null });
    updates.item().click();
    updates.item().click();
    await settle();
    expect(asked).toHaveLength(1);
  });

  it('says that there is nothing new when the person asked', async () => {
    const { asked, updates } = setup([], { check: async () => null });
    updates.item().click();
    await settle();
    expect(asked).toEqual(['Yana Desktop is up to date']);
  });

  it('offers the update again after a download that failed', async () => {
    const { asked, updates } = setup([0], { download: () => Promise.reject(new Error('cut off')) });
    updates.start();
    await settle();
    expect(asked.at(-1)).toBe('Yana Desktop 1.1.0 could not be installed');
    expect(updates.item().label).toBe('Update to 1.1.0…');
  });
});
