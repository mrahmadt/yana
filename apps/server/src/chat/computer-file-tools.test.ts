import { describe, expect, it } from 'vitest';
import type { ComputersService } from '../computers/computers.service';
import { computerTools } from './computer-tools';
import { NO_LIMITS } from './no-limits.test-helper';
import type { ToolOutcome } from './tools';

type Request = { op: string; cwd: string } & Record<string, unknown>;

// The file tools against a computer in memory: what they send, and what the model and the page get.
function setup(answers: Record<string, unknown>[], sees = false) {
  let pictures = 0;
  const sent: Request[] = [];
  const order: string[] = [];
  const notices: ('rebuilt' | 'updated')[] = [];
  const computers = {
    firstSend: async () => true,
    takeNotice: async () => notices.shift() ?? null,
    async run(_assistant: string, spec: { command: string; cwd: string }) {
      order.push(`run ${spec.command}`);
      return { code: 0, output: '', outputBytes: 0, cwd: '/home/yana/project', ended: 'done' as const };
    },
    async file(_assistant: string, request: Request) {
      sent.push(request);
      order.push(`file ${request.op}`);
      return answers.shift() ?? { ok: false, error: 'failed', message: 'no answer' };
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
    ...(sees && { screen: { save: async () => `kept${++pictures}` } }),
  });
  const call = async (name: string, input: unknown, callId = name) => {
    const tool = tools[name];
    if (!tool) throw new Error(`no ${name}`);
    const outcome = await tool.run(input, { signal: new AbortController().signal, callId });
    tool.completed?.(outcome);
    return outcome;
  };
  return { tools, call, sent, order, notices };
}

describe('the file tools', () => {
  it('start relative paths where the last command ended, and send the version that the reply read', async () => {
    const { call, sent } = setup([
      {
        ok: true,
        path: '/home/yana/project/app.py',
        kind: 'text',
        lines: '1\tprint(1)',
        to: 1,
        totalLines: 1,
        version: 'v1',
      },
      { ok: true, path: '/home/yana/project/app.py', replaced: 1, line: 1, version: 'v2' },
      { ok: true, path: '/home/yana/project/app.py', created: false, bytes: 9, version: 'v3' },
    ]);
    await call('computer_run', { command: 'cd project' });
    expect(await call('computer_read', { path: 'app.py' })).toMatchObject({
      status: 'done',
      summary: 'Read `~/project/app.py`',
      output: { lines: '1\tprint(1)', totalLines: 1 },
    });
    const edited = await call('computer_edit', { path: './app.py', old: 'print(1)', new: 'print(2)' });
    expect(edited).toMatchObject({
      summary: 'Edited `~/project/app.py`',
      computerFile: { path: '/home/yana/project/app.py', old: 'print(1)', new: 'print(2)' },
    });
    await call('computer_write', { path: '/home/yana/project/app.py', content: 'print(3)\n' });
    expect(sent.map((request) => [request.op, request.cwd, request.expect])).toEqual([
      ['read', '/home/yana/project', undefined],
      ['edit', '/home/yana/project', 'v1'],
      ['write', '/home/yana/project', 'v2'],
    ]);
  });

  it('keeps the versions of saved results given back after a restart', async () => {
    const { tools, call, sent } = setup([{ ok: true, path: '/srv/a.txt', created: false, bytes: 1, version: 'v9' }]);
    tools.computer_read?.completed?.({
      output: { path: '/srv/a.txt', version: 'v8' },
      status: 'done',
      summary: '',
    } as ToolOutcome);
    await call('computer_write', { path: '/srv/a.txt', content: 'x' });
    expect(sent[0]?.expect).toBe('v8');
  });

  it('says what failed, and refuses a write over 100,000 bytes without sending it', async () => {
    const { call, sent } = setup([
      {
        ok: false,
        error: 'not-read',
        message: '/home/yana/a.txt exists and was not read in this reply: read it first',
      },
    ]);
    expect(await call('computer_write', { path: 'a.txt', content: 'x' })).toMatchObject({
      status: 'failed',
      summary: 'Couldn’t write `a.txt`: /home/yana/a.txt exists and was not read in this reply: read it first',
      output: { error: expect.stringContaining('read it first') },
    });
    expect(await call('computer_write', { path: 'b.txt', content: 'é'.repeat(60_000) }, 'w2')).toMatchObject({
      status: 'failed',
      summary: 'Couldn’t write `b.txt`: too long',
    });
    expect(sent).toHaveLength(1);
  });

  it('shows the start of a written file with vault values hidden, and lists and searches in lines', async () => {
    const { call } = setup([
      { ok: true, path: '/home/yana/.env', created: true, bytes: 12, version: 'v1' },
      {
        ok: true,
        path: '/home/yana',
        entries: [
          { name: 'notes', kind: 'folder', modified: '2026-12-21T05:00:00+00:00' },
          { name: 'a.txt', kind: 'file', size: 2048, modified: '2026-12-21T05:00:00+00:00' },
        ],
        more: false,
      },
      { ok: true, path: '/home/yana', matches: ['/home/yana/a.txt:1:an invoice'], more: false },
      { ok: true, path: '/home/yana', matches: [], more: false },
    ]);
    expect((await call('computer_write', { path: '~/.env', content: 'KEY=s3cret\n' })).computerFile).toEqual({
      path: '/home/yana/.env',
      preview: 'KEY=[hidden]\n',
    });
    expect(await call('computer_list', { path: '~' })).toMatchObject({
      summary: 'Listed `~`',
      output: { entries: 'notes/\na.txt  2.0 KB  2026-12-21 05:00' },
    });
    expect(await call('computer_search', { pattern: 'invoice' })).toMatchObject({
      summary: 'Searched for `invoice`: 1 found',
      output: { matches: '/home/yana/a.txt:1:an invoice' },
    });
    expect(await call('computer_search', { name: '*.pdf' }, 's2')).toMatchObject({
      summary: 'Searched for `*.pdf`: nothing found',
    });
  });

  it('reads whole lines from the start as far as the room goes, and says where to go on', async () => {
    const lines = Array.from({ length: 2000 }, (_, i) => `${i + 1}\t${'x'.repeat(40)}`).join('\n');
    const { call } = setup([
      { ok: true, path: '/home/yana/big.txt', kind: 'text', lines, from: 1, to: 2000, totalLines: 5000, version: 'v' },
    ]);
    const output = (await call('computer_read', { path: 'big.txt' })).output as { lines: string; more: string };
    const kept = output.lines.split('\n');
    expect(kept[0]).toMatch(/^1\t/);
    const last = Number(kept.at(-1)?.split('\t')[0]);
    expect(kept).toHaveLength(last);
    expect(output.lines.length).toBeLessThanOrEqual(30_000);
    expect(output.more).toBe(`Lines ${last + 1} to 5000 are not shown; read them with offset ${last + 1}.`);
  });

  it('resolves $HOME and ~ on the server, so a file read one way is written the other', async () => {
    const { call, sent } = setup([
      { ok: true, path: '/home/yana/x', kind: 'text', lines: '1\ta', from: 1, to: 1, totalLines: 1, version: 'v1' },
      { ok: true, path: '/home/yana/x', created: false, bytes: 1, version: 'v2' },
    ]);
    await call('computer_read', { path: '$HOME/x' });
    await call('computer_write', { path: '~/x', content: 'b' });
    expect(sent.map((request) => [request.path, request.expect])).toEqual([
      ['/home/yana/x', undefined],
      ['/home/yana/x', 'v1'],
    ]);
  });

  it('says when a line is longer than the room and only its start is shown', async () => {
    const { call } = setup([
      {
        ok: true,
        path: '/home/yana/one.json',
        kind: 'text',
        lines: `1\t${'x'.repeat(40_000)}`,
        from: 1,
        to: 1,
        totalLines: 1,
        version: 'v',
      },
    ]);
    const output = (await call('computer_read', { path: 'one.json' })).output as { lines: string; note: string };
    expect(output.lines.length).toBeLessThanOrEqual(30_000);
    expect(output.note).toContain('Line 1 is 40000 characters long');
  });

  it('shows a file as pictures to a model that sees them, and to no other', async () => {
    const picture = (label: string) => ({ label, width: 905, height: 1280, data: 'AAAA' });
    const { call, sent } = setup(
      [
        {
          ok: true,
          path: '/home/yana/offer.docx',
          version: 'v',
          totalPages: 9,
          pages: '7-8',
          pictures: [picture('page 7'), picture('page 8')],
        },
        { ok: false, error: 'not-seen', message: 'notes.txt is not a picture' },
      ],
      true,
    );
    const looked = await call('computer_look', { path: 'offer.docx', pages: '7-8' });
    expect(sent[0]).toMatchObject({ op: 'look', path: '/home/yana/offer.docx', pages: '7-8' });
    expect(looked).toMatchObject({
      status: 'done',
      summary: 'Looked at `~/offer.docx`, pages 7–8 of 9',
      images: [
        { fileId: 'look:kept1', name: 'offer.docx, page 7', width: 905, height: 1280 },
        { fileId: 'look:kept2', name: 'offer.docx, page 8' },
      ],
    });
    expect(JSON.stringify(looked.output)).not.toContain('AAAA');
    expect(await call('computer_look', { path: 'notes.txt' })).toMatchObject({ status: 'failed' });
    expect(setup([]).tools.computer_look).toBeUndefined();
  });

  it('names a skill that it reads by what it is for', async () => {
    const path = '/opt/yana/skills/docx/SKILL.md';
    const { call } = setup([{ ok: true, path, kind: 'text', lines: '1\tWord', from: 1, to: 1, totalLines: 1 }]);
    expect(await call('computer_read', { path })).toMatchObject({ summary: 'Read how to make Word files' });
  });

  it('tells the model and the page once that the computer was rebuilt', async () => {
    const { call, notices } = setup([
      { ok: true, path: '/home/yana', entries: [], more: false },
      { ok: true, path: '/home/yana', entries: [], more: false },
    ]);
    notices.push('rebuilt');
    const first = await call('computer_list', { path: '~' });
    expect(first.computerNote).toBe('rebuilt');
    expect((first.output as { computer: string }).computer).toContain('programs installed with sudo are gone');
    expect((await call('computer_list', { path: '~' }, 'l2')).computerNote).toBeUndefined();
  });

  it('runs file calls and commands made together in the order they were called', async () => {
    const { tools, order } = setup([
      { ok: true, path: '/home/yana/project/x', kind: 'text', lines: '', to: 0, totalLines: 0, version: 'v' },
    ]);
    const context = { signal: new AbortController().signal };
    await Promise.all([
      tools.computer_run?.run({ command: 'cd project' }, { ...context, callId: '1' }),
      tools.computer_read?.run({ path: 'x' }, { ...context, callId: '2' }),
    ]);
    expect(order).toEqual(['run cd project', 'file read']);
  });
});
