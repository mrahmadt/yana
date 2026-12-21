import { describe, expect, it } from 'vitest';
import { readSkillFile } from './skill-file';

describe('a skill file', () => {
  it('reads the name and description of its front matter, and the rest as instructions', () => {
    expect(
      readSkillFile(
        '﻿---\r\nname: weekly-report\r\ndescription: "When I ask for the weekly report."\r\nlicense: MIT\r\n---\r\n\r\n# Steps\r\n1. Collect.\r\n',
      ),
    ).toEqual({
      name: 'weekly-report',
      description: 'When I ask for the weekly report.',
      instructions: '# Steps\n1. Collect.',
    });
  });

  it('takes a file without front matter as instructions only', () => {
    expect(readSkillFile('  Just do it.\n')).toEqual({ instructions: 'Just do it.' });
    expect(readSkillFile('---\nname: x\nno end')).toEqual({ instructions: '---\nname: x\nno end' });
  });

  it('reads a value written as a block over several lines', () => {
    expect(
      readSkillFile('---\nname: pdf\ndescription: >-\n  Fill forms\n  and read them.\nlicense: MIT\n---\nBody')
        .description,
    ).toBe('Fill forms and read them.');
    expect(readSkillFile('---\ndescription: |\n  One.\n  Two.\n---\nBody').description).toBe('One.\nTwo.');
  });

  it('leaves out an empty field', () => {
    expect(readSkillFile("---\nname: ''\ndescription:\n---\nBody")).toEqual({
      name: undefined,
      description: undefined,
      instructions: 'Body',
    });
  });
});
