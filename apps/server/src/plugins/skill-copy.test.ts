import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { copySkillFiles } from './skill-copy';
import { loadSkillTool } from './skills';

// A computer whose home is a folder here: its commands run in bash, its writes go to files, and a write can fail.
const fakeComputer = (failOn?: string) => {
  const home = mkdtempSync(join(tmpdir(), 'skill-copy-'));
  const local = (path: string) => path.replaceAll('/home/yana', home);
  const commands: string[] = [];
  const written: string[] = [];
  return {
    commands,
    written,
    exists: (path: string) => existsSync(local(path)),
    mode: (path: string) => statSync(local(path)).mode & 0o111,
    touch: (path: string) => writeFileSync(local(path), ''),
    computer: {
      run: async (_assistant: string, spec: { command: string }) => {
        commands.push(spec.command);
        const ran = spawnSync('bash', ['-c', local(spec.command)], { encoding: 'utf8' });
        return {
          code: ran.status ?? 1,
          output: ran.stdout + ran.stderr,
          outputBytes: 0,
          cwd: null,
          ended: 'done' as const,
        };
      },
      file: async (_assistant: string, request: { op: string; path?: unknown; content?: unknown }) => {
        const path = String(request.path);
        if (failOn && path.endsWith(failOn)) return { ok: false, error: 'too-large', message: `${path} is too large` };
        mkdirSync(dirname(local(path)), { recursive: true });
        writeFileSync(local(path), String(request.content));
        written.push(path);
        return { ok: true, path };
      },
    },
  };
};
const signal = new AbortController().signal;

describe('copying a skill to the computer', () => {
  it('empties the folder, writes each file and makes the scripts with "#!" runnable, once for each version', async () => {
    const fake = fakeComputer();
    const files = {
      'scripts/fill.py': '#!/usr/bin/env python3\nprint(1)',
      'forms.md': '# Forms',
      "it's.sh": '#!/bin/sh',
    };
    const copy = (version: string) => copySkillFiles(fake.computer as never, 'a1', 'pdf', version, files, signal);
    expect(await copy('s1@c1')).toEqual({ folder: '/home/yana/skills/pdf', skipped: [] });
    expect(fake.written.sort()).toEqual([
      '/home/yana/skills/pdf/forms.md',
      "/home/yana/skills/pdf/it's.sh",
      '/home/yana/skills/pdf/scripts/fill.py',
    ]);
    expect(fake.mode('/home/yana/skills/pdf/scripts/fill.py')).not.toBe(0);
    expect(fake.mode("/home/yana/skills/pdf/it's.sh")).not.toBe(0);
    expect(fake.mode('/home/yana/skills/pdf/forms.md')).toBe(0);

    // The same version again: one command, nothing written, and what the assistant added stays.
    fake.touch('/home/yana/skills/pdf/output.pdf');
    fake.written.length = 0;
    const before = fake.commands.length;
    expect(await copy('s1@c1')).toEqual({ folder: '/home/yana/skills/pdf', skipped: [] });
    expect(fake.commands.length - before).toBe(1);
    expect(fake.written).toEqual([]);
    expect(fake.exists('/home/yana/skills/pdf/output.pdf')).toBe(true);

    // Another version: the folder is made again.
    expect(await copy('s2@c2')).toEqual({ folder: '/home/yana/skills/pdf', skipped: [] });
    expect(fake.written).toHaveLength(3);
    expect(fake.exists('/home/yana/skills/pdf/output.pdf')).toBe(false);
  });

  it('goes on past a file the computer refuses, and names it', async () => {
    const fake = fakeComputer('big.md');
    expect(
      await copySkillFiles(fake.computer as never, 'a1', 'pdf', 'v1', { 'big.md': 'x', 'ok.md': 'y' }, signal),
    ).toEqual({
      folder: '/home/yana/skills/pdf',
      skipped: ['big.md'],
    });
  });

  it('load_skill puts the files on the computer and says where, or why not', async () => {
    const make = (result: { folder: string; skipped: string[] } | { error: string }) =>
      loadSkillTool({
        lines: [{ id: 'id-pdf', name: 'pdf', description: 'PDFs' }],
        load: async () => ({ instructions: 'Run fill.py.', files: { 'fill.py': 'x' }, version: 'v1' }),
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
