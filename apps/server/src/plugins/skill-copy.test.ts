import { describe, expect, it } from 'vitest';
import { copySkillFiles } from './skill-copy';
import { loadSkillTool } from './skills';

// A computer that keeps what it is told, and can fail a write.
const fakeComputer = (failOn?: string) => {
  const commands: string[] = [];
  const written: Record<string, string> = {};
  return {
    commands,
    written,
    computer: {
      run: async (_assistant: string, spec: { command: string }) => {
        commands.push(spec.command);
        return { code: 0, output: '', outputBytes: 0, cwd: null, ended: 'done' as const };
      },
      file: async (_assistant: string, request: { op: string; path?: unknown; content?: unknown }) => {
        const path = String(request.path);
        if (failOn && path.endsWith(failOn)) return { ok: false, error: 'too-large', message: `${path} is too large` };
        written[path] = String(request.content);
        return { ok: true, path };
      },
    },
  };
};
const signal = new AbortController().signal;

describe('copying a skill to the computer', () => {
  it('empties the folder, writes each file, and makes the scripts with "#!" runnable', async () => {
    const fake = fakeComputer();
    const files = {
      'scripts/fill.py': '#!/usr/bin/env python3\nprint(1)',
      'forms.md': '# Forms',
      "it's.sh": '#!/bin/sh',
    };
    expect(await copySkillFiles(fake.computer as never, 'a1', 'pdf', files, signal)).toEqual({
      folder: '/home/yana/skills/pdf',
      skipped: [],
    });
    expect(fake.commands[0]).toBe("rm -rf -- '/home/yana/skills/pdf' && mkdir -p -- '/home/yana/skills/pdf'");
    expect(Object.keys(fake.written).sort()).toEqual([
      '/home/yana/skills/pdf/forms.md',
      "/home/yana/skills/pdf/it's.sh",
      '/home/yana/skills/pdf/scripts/fill.py',
    ]);
    expect(fake.commands[1]).toBe(
      "chmod +x -- '/home/yana/skills/pdf/scripts/fill.py' '/home/yana/skills/pdf/it'\\''s.sh'",
    );
  });

  it('goes on past a file the computer refuses, and names it', async () => {
    const fake = fakeComputer('big.md');
    expect(await copySkillFiles(fake.computer as never, 'a1', 'pdf', { 'big.md': 'x', 'ok.md': 'y' }, signal)).toEqual({
      folder: '/home/yana/skills/pdf',
      skipped: ['big.md'],
    });
  });

  it('load_skill puts the files on the computer and says where, or why not', async () => {
    const make = (result: { folder: string; skipped: string[] } | { error: string }) =>
      loadSkillTool({
        lines: [{ id: 'id-pdf', name: 'pdf', description: 'PDFs' }],
        load: async () => ({ instructions: 'Run fill.py.', files: { 'fill.py': 'x' } }),
        maxChars: () => 1_000,
        room: () => 1_000,
        used: () => {},
        copy: async () => result,
      });
    const ok = await make({ folder: '/home/yana/skills/pdf', skipped: [] }).run({ name: 'pdf' }, { signal });
    expect(ok.output).toMatchObject({ folder: expect.stringContaining('/home/yana/skills/pdf') });
    const no = await make({ error: 'stopped' }).run({ name: 'pdf' }, { signal });
    expect(no.status).toBe('done');
    expect(no.output).toMatchObject({
      computer: expect.stringContaining('could not be put on your computer (stopped)'),
    });
  });
});
