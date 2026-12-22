import { GROUP_REPLIES_MAX } from '@app/contracts';
import { describe, expect, it } from 'vitest';
import { askedBy, askMemberTool, groupQueue, groupRoom } from './group-asks';

const reply = (assistantId: string, asked: string[] = [], status = 'complete') => ({ assistantId, status, asked });

describe('groupQueue', () => {
  it('takes off each member when it answers', () => {
    expect(groupQueue(['t', 'm'], [])).toEqual(['t', 'm']);
    expect(groupQueue(['t', 'm'], [reply('t')])).toEqual(['m']);
    expect(groupQueue(['t', 'm'], [reply('t'), reply('m')])).toEqual([]);
  });
  it('puts the members asked first, and a waiting member that is asked answers once', () => {
    expect(groupQueue(['t'], [reply('t', ['m'])])).toEqual(['m']);
    expect(groupQueue(['t', 'c'], [reply('t', ['m'])])).toEqual(['m', 'c']);
    expect(groupQueue(['t', 'c', 'm'], [reply('t', ['m'])])).toEqual(['m', 'c']);
    expect(groupQueue(['t'], [reply('t', ['m', 'c', 'm'])])).toEqual(['m', 'c']);
  });
  it('lets the asked member ask back', () => {
    expect(groupQueue(['t'], [reply('t', ['m']), reply('m', ['t'])])).toEqual(['t']);
    expect(groupQueue(['t'], [reply('t', ['m']), reply('m', ['t']), reply('t')])).toEqual([]);
  });
  it('a failed or stopped reply asks no one; a member never asks itself', () => {
    expect(groupQueue(['t', 'c'], [reply('t', ['m'], 'failed')])).toEqual(['c']);
    expect(groupQueue(['t'], [reply('t', ['m'], 'stopped')])).toEqual([]);
    expect(groupQueue(['t'], [reply('t', ['t'])])).toEqual([]);
    // Stop ends those that waited, also when a failed reply is tried again after it.
    expect(groupQueue(['t', 'm', 'c'], [reply('t', [], 'failed'), reply('m', [], 'stopped'), reply('t')])).toEqual([]);
  });
});

describe('groupRoom', () => {
  it('counts the replies so far, this one and those that wait', () => {
    expect(groupRoom(['t'], [], 't')).toBe(GROUP_REPLIES_MAX - 1);
    expect(groupRoom(['t', 'm', 'c'], [], 't')).toBe(GROUP_REPLIES_MAX - 3);
    expect(groupRoom(['t'], [reply('t', ['m']), reply('m', ['t']), reply('t', ['m']), reply('m', ['t'])], 't')).toBe(
      GROUP_REPLIES_MAX - 5,
    );
    expect(
      groupRoom(
        ['t'],
        [1, 2, 3, 4, 5].map((at) => reply(at % 2 ? 't' : 'm', [at % 2 ? 'm' : 't'])),
        'm',
      ),
    ).toBe(0);
  });
});

describe('askMemberTool', () => {
  const others = [
    { id: 'm', label: 'Money' },
    { id: 'c', label: 'Chef' },
  ];
  const run = async (tool: ReturnType<typeof askMemberTool>, assistant: string) => {
    const outcome = await tool.run(
      { assistant, question: 'Does it fit 2,000 SAR?' },
      { signal: new AbortController().signal },
    );
    tool.completed?.(outcome);
    return outcome;
  };
  it('asks a member, and gives the line its question', async () => {
    const outcome = await run(askMemberTool({ others, waiting: [], room: 1 }), 'Money');
    expect(outcome).toMatchObject({
      status: 'done',
      summary: 'Asked Money',
      ask: { assistantId: 'm', name: 'Money', question: 'Does it fit 2,000 SAR?' },
    });
    expect(askedBy([{ name: 'ask_member', status: 'done', ask: { assistantId: 'm' } }])).toEqual(['m']);
    expect(askedBy([{ name: 'ask_assistant', status: 'done', ask: { assistantId: 'm' } }])).toEqual([]);
  });
  it('refuses a name that is no other member, and a new member once no room is left', async () => {
    const tool = askMemberTool({ others, waiting: ['c'], room: 1 });
    expect((await run(tool, 'Travel')).status).toBe('failed');
    expect((await run(tool, 'Money')).status).toBe('done');
    // Chef waits anyway, and Money was asked already: neither takes room.
    expect((await run(tool, 'Chef')).status).toBe('done');
    expect((await run(tool, 'Money')).status).toBe('done');
    const one = askMemberTool({ others, waiting: [], room: 1 });
    expect((await run(one, 'Money')).status).toBe('done');
    expect((await run(one, 'Chef')).status).toBe('failed');
    const full = askMemberTool({ others, waiting: [], room: 0 });
    expect((await run(full, 'Money')).status).toBe('failed');
  });
});
