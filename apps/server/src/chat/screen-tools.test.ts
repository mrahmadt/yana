import { describe, expect, it } from 'vitest';
import type { ScreenAction, ScreenAnswer } from '../computers/client';
import type { ComputersService, WorkState } from '../computers/computers.service';
import { computerGuide, computerTools } from './computer-tools';
import { NO_LIMITS } from './no-limits.test-helper';

// The screen tools and Needs you against a computers service in memory: what they send, and what the model and the
// page get.
function setup(answers: { answer: ScreenAnswer; handedBack?: boolean }[], screen = true) {
  const sent: ScreenAction[][] = [];
  const lines: string[] = [];
  const saved: number[] = [];
  const computers = {
    takeNotice: async () => null,
    async screenAct(
      _assistant: string,
      actions: ScreenAction[],
      _signal: AbortSignal,
      state: (now: WorkState) => void,
    ) {
      sent.push(actions);
      state('queued');
      state('running');
      const next = answers.shift();
      if (!next) throw new Error('no answer');
      return { answer: next.answer, handedBack: next.handedBack ?? false };
    },
  } as unknown as ComputersService;
  const tools = computerTools({
    payments: NO_LIMITS,
    computers,
    assistantId: 'a',
    workflowId: 'w',
    maxChars: () => 50_000,
    used: () => {},
    hide: (text) => text.replaceAll('s3cret', '[hidden]'),
    ...(screen && {
      screen: {
        save: async (png: Buffer) => {
          saved.push(png.length);
          return `p${saved.length}`;
        },
      },
    }),
  });
  const call = (name: string, input: unknown) => {
    const tool = tools[name];
    if (!tool) throw new Error(`no ${name}`);
    return tool.run(input, { signal: new AbortController().signal, callId: 'c1', show: (line) => lines.push(line) });
  };
  return { tools, call, sent, lines, saved };
}

const picture: ScreenAnswer = {
  ok: true,
  picture: Buffer.from('png-bytes').toString('base64'),
  width: 1280,
  height: 800,
  title: 'Mousepad',
};

describe('screen tools', () => {
  it('are offered only with the screen, and the guide says so', () => {
    expect(Object.keys(setup([]).tools)).toEqual(expect.arrayContaining(['screen_look', 'screen_act']));
    const without = Object.keys(setup([], false).tools);
    expect(without).not.toContain('screen_look');
    expect(without).toContain('computer_needs_you');
    expect(computerGuide(true)).toContain('screen_look');
    expect(computerGuide(false)).toContain('You cannot see its screen');
    expect(computerGuide(true)).not.toContain('reaches the internet only');
    expect(computerGuide(true, true, true)).toContain('reaches the internet only');
  });

  it('looks: the picture is kept with the reply and given to the model by reference', async () => {
    const { call, saved, lines } = setup([{ answer: picture }]);
    const outcome = await call('screen_look', {});
    expect(saved).toEqual([9]);
    expect(lines).toContain('Waiting for the screen…');
    expect(outcome).toMatchObject({
      status: 'done',
      summary: 'Looked at the screen',
      screenPicture: 'p1',
      images: [{ fileId: 'screen:p1', width: 1280, height: 800 }],
      output: { screen: '1280x800', activeWindow: 'Mousepad' },
    });
  });

  it('acts in order and says each action on one line, with vault values hidden', async () => {
    const { call, sent } = setup([{ answer: picture }]);
    const outcome = await call('screen_act', {
      actions: [
        { action: 'click', x: 700, y: 395 },
        { action: 'type', text: 'my s3cret' },
        { action: 'key', key: 'ctrl+s' },
        { action: 'drag', x: 1, y: 2, toX: 3, toY: 4 },
      ],
    });
    expect(sent[0]).toEqual([
      { action: 'click', x: 700, y: 395 },
      { action: 'type', text: 'my s3cret' },
      { action: 'key', key: 'ctrl+s' },
      { action: 'drag', x: 1, y: 2, to: { x: 3, y: 4 } },
    ]);
    expect(outcome.summary).toBe(
      'Clicked at 700, 395 · typed “my [hidden]” · pressed Ctrl+S · dragged from 1, 2 to 3, 4',
    );
  });

  it('refuses an action off the screen before doing anything', async () => {
    const { call, sent } = setup([{ answer: picture }]);
    const outcome = await call('screen_act', { actions: [{ action: 'click', x: 1280, y: 10 }] });
    expect(sent).toEqual([]);
    expect(outcome).toMatchObject({ status: 'failed', output: { error: expect.stringContaining('0 to 1279') } });
  });

  it('after the person used the screen, says the actions were not done', async () => {
    const { call } = setup([{ answer: picture, handedBack: true }]);
    const outcome = await call('screen_act', { actions: [{ action: 'key', key: 'Return' }] });
    expect(outcome).toMatchObject({
      status: 'done',
      summary: 'Looked at the screen after you used it',
      output: { note: expect.stringContaining('your actions were not done') },
    });
  });

  it('says what failed on the computer', async () => {
    const { call } = setup([{ answer: { ok: false, error: 'refused', message: 'xdotool failed', done: 1 } }]);
    const outcome = await call('screen_act', {
      actions: [
        { action: 'click', x: 1, y: 1 },
        { action: 'key', key: 'nope' },
      ],
    });
    expect(outcome).toMatchObject({
      status: 'failed',
      output: { error: 'xdotool failed (after 1 of the actions)' },
    });
  });
});

describe('computer_needs_you', () => {
  it('asks with the whole reason, and after I’m done gives the screen again', async () => {
    const { tools, call } = setup([{ answer: picture }]);
    const reason = 'Please tick the box on the sign-in page, then click Verify. '.repeat(3).trim();
    expect(tools.computer_needs_you?.approval?.({ reason })).toEqual({
      action: 'help on the computer',
      detail: reason,
      needsYou: true,
    });
    const outcome = await call('computer_needs_you', { reason });
    expect(outcome).toMatchObject({
      status: 'done',
      summary: expect.stringMatching(/^You helped on the computer: Please tick.*…$/),
      screenPicture: 'p1',
      output: { done: true, note: 'The person says they are done.', activeWindow: 'Mousepad' },
    });
  });

  it('without the screen, just says the person is done', async () => {
    const { call } = setup([], false);
    expect(await call('computer_needs_you', { reason: 'Sign in' })).toMatchObject({
      status: 'done',
      output: { done: true },
      summary: 'You helped on the computer: Sign in',
    });
  });
});
