import { describe, expect, it } from 'vitest';
import { ComputerServiceError, type RunResult } from '../computers/client';
import type { ComputersService } from '../computers/computers.service';
import { computerTools } from './computer-tools';
import { cutOutput } from './cut-output';
import { NO_LIMITS } from './no-limits.test-helper';
import type { ToolOutcome } from './tools';

// The tool against a computers service in memory: what it sends, and what the model and the page get.
function setup(results: (RunResult | Error)[], options: { sent?: boolean; asleep?: boolean } = {}) {
  const runs: { cwd: string; command: string; timeoutSeconds: number }[] = [];
  const lines: string[] = [];
  let used = '';
  const computers = {
    firstSend: async () => options.sent !== true,
    takeNotice: async () => null,
    async run(_assistant: string, spec: { cwd: string; command: string; timeoutSeconds: number }, _signal, state) {
      runs.push(spec);
      if (options.asleep) {
        state('starting');
        state('running');
      }
      const next = results.shift();
      if (!next || next instanceof Error) throw next ?? new Error('no result');
      return next;
    },
  } as Pick<ComputersService, 'firstSend' | 'run' | 'takeNotice'> as ComputersService;
  const tool = computerTools({
    payments: NO_LIMITS,
    computers,
    assistantId: 'a',
    workflowId: 'w',
    maxChars: () => 50_000,
    used: (text) => {
      used += text;
    },
    hide: (text) => text.replaceAll('s3cret', '[hidden]'),
  }).computer_run;
  if (!tool) throw new Error('no tool');
  const call = async (input: unknown, callId = 'c1') => {
    const outcome = await tool.run(input, {
      signal: new AbortController().signal,
      callId,
      show: (line) => lines.push(line),
    });
    tool.completed?.(outcome);
    return outcome;
  };
  return { tool, call, runs, lines, used: () => used };
}

const ok = (more: Partial<RunResult> = {}): RunResult => ({
  code: 0,
  output: 'hello\n',
  outputBytes: 6,
  cwd: '/home/yana',
  ended: 'done',
  ...more,
});

describe('computer_run', () => {
  it('runs from the folder the last command ended in, and says how it went', async () => {
    const { call, runs, lines } = setup([ok({ cwd: '/tmp/w' }), ok({ code: 2, cwd: null, output: 's3cret no\n' })], {
      asleep: true,
    });
    const first = await call({ command: 'mkdir -p /tmp/w && cd /tmp/w' });
    expect(first).toMatchObject({
      status: 'done',
      summary: 'Ran `mkdir -p /tmp/w && cd /tmp/w`',
      output: { exitCode: 0, folder: '/tmp/w' },
    });
    expect(lines).toEqual(['Starting the computer…', 'Running `mkdir -p /tmp/w && cd /tmp/w`…']);
    const second = await call({ command: 'grep s3cret x; exit 2', timeoutSeconds: 30 }, 'c2');
    expect(runs.map((run) => [run.cwd, run.timeoutSeconds])).toEqual([
      ['/home/yana', 120],
      ['/tmp/w', 30],
    ]);
    // A command that ran is done for the reply; the page marks its exit code. Vault values stay off the page.
    expect(second).toMatchObject({ status: 'done', summary: '`grep [hidden] x; exit 2` failed (exit 2)' });
    expect(second.computer).toEqual({ command: 'grep [hidden] x; exit 2', exitCode: 2, output: '[hidden] no\n' });
    expect((second.output as { folder: string }).folder).toBe('/tmp/w');
  });

  it('keeps the folder of a saved result given back after a restart', async () => {
    const { tool, call, runs } = setup([ok()]);
    tool.completed?.({ output: { folder: '/srv' }, status: 'done', summary: '' } as ToolOutcome);
    await call({ command: 'ls' });
    expect(runs[0]?.cwd).toBe('/srv');
  });

  it('does not send again a command that a try ended by a restart had sent', async () => {
    const { call, runs } = setup([ok()], { sent: true });
    const outcome = await call({ command: 'rm -rf build' });
    expect(runs).toHaveLength(0);
    expect(outcome).toMatchObject({ status: 'failed', summary: '`rm -rf build`: result unknown after a restart' });
  });

  it('says when the time limit ended it, and when it could not run', async () => {
    const { call } = setup([
      ok({ ended: 'timedout', code: 143 }),
      new Error('There is no room on the server'),
      new ComputerServiceError('lost', 'Its result did not come back'),
    ]);
    expect(await call({ command: 'sleep 300', timeoutSeconds: 5 })).toMatchObject({
      status: 'done',
      summary: '`sleep 300` timed out after 5 s',
      output: { ended: expect.stringContaining('5 seconds') },
      computer: { ended: 'timedout' },
    });
    expect(await call({ command: 'ls' }, 'c2')).toMatchObject({
      status: 'failed',
      summary: '`ls` did not run: There is no room on the server',
      computer: { exitCode: null },
    });
    // Sent, but its result did not come back: it may have run.
    expect(await call({ command: 'make' }, 'c3')).toMatchObject({
      status: 'failed',
      summary: '`make`: result unknown',
      output: { error: expect.stringContaining('Check what it did') },
      computer: { ended: 'unknown' },
    });
    expect(await call({ command: `echo ${'é'.repeat(60_000)}` }, 'c4')).toMatchObject({
      status: 'failed',
      output: { error: expect.stringContaining('100,000 bytes') },
    });
  });

  it('keeps output that JSON cannot hold out of the result', async () => {
    const { call } = setup([ok({ output: `a\0b ${'x'.repeat(5000)}\ud83d` })]);
    const outcome = await call({ command: 'cat /proc/1/environ' });
    expect(JSON.stringify(outcome)).not.toMatch(/\\u0000|\\ud83d/);
  });

  it('runs commands called together one after another, each from where the last ended', async () => {
    const { tool, runs } = setup([ok({ cwd: '/a' }), ok({ cwd: '/b' })]);
    const context = { signal: new AbortController().signal };
    await Promise.all([
      tool.run({ command: 'cd /a' }, { ...context, callId: 'x' }),
      tool.run({ command: 'pwd' }, { ...context, callId: 'y' }),
    ]);
    expect(runs.map((run) => [run.command, run.cwd])).toEqual([
      ['cd /a', '/home/yana'],
      ['pwd', '/a'],
    ]);
  });

  it('gives the model the start and the end of a long output, and charges it', async () => {
    const long = `${'a'.repeat(40_000)}${'z'.repeat(40_000)}`;
    const { call, used } = setup([ok({ output: long })]);
    const output = (await call({ command: 'cat big' })).output as { output: string };
    expect(output.output.length).toBeLessThan(30_100);
    expect(output.output).toMatch(/^a+\n\[… 50000 characters left out …\]\nz+$/);
    expect(used()).toBe(output.output);
    expect(cutOutput('short', 10)).toBe('short');
  });
});
