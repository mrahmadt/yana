import { expect, it, vi } from 'vitest';
import { RequiredSkills } from './required-skills';

const skill = { id: 'one', name: 'guide', instructions: 'Check the date.' };
const target = async () => true;
const setup = () =>
  new RequiredSkills({
    load: async () => [skill],
    room: () => 1000,
    used: vi.fn(),
    hide: (text) => text,
    save: (_, work) => work(),
  });

it('requires a complete result in the fitted prompt, including after compaction', async () => {
  const gate = setup();
  const first = await gate.before('plugin', 'a', target);
  expect(first?.output).toMatchObject({ skills: [{ instructions: skill.instructions }] });
  expect(first?.summaryKey).toBe('toolLines.requiredSkillsLoaded');
  const result = {
    type: 'tool-result' as const,
    toolCallId: 'a',
    output: { type: 'json' as const, value: first?.output },
  };
  gate.observe([{ ...result, output: { type: 'json', value: { skills: [{ instructions: 'Check' }] } } }]);
  expect(await gate.before('plugin', 'b', target)).toBeTruthy();
  gate.observe([result]);
  expect(await gate.before('plugin', 'c', target)).toBeNull();
  gate.observe([]);
  expect(await gate.before('plugin', 'd', target)).toBeTruthy();
});

it('does not credit another run or an untrusted tool for a matching body', async () => {
  const first = await setup().before('plugin', 'a', target);
  const next = setup();
  next.observe([{ type: 'tool-result', toolCallId: 'a', output: { type: 'json', value: first?.output } }]);
  expect(await next.before('plugin', 'b', target)).toBeTruthy();
});

it('deduplicates siblings only, even when replay skips observing a subsequent model step', async () => {
  const gate = setup();
  await gate.before('plugin', 'a', target, 0);
  const sibling = await gate.before('plugin', 'b', target, 0);
  expect(sibling?.summaryKey).toBe('toolLines.requiredSkillsWithheld');
  expect(sibling?.output).not.toHaveProperty('skills');
  const later = await gate.before('plugin', 'c', target, 1);
  expect(later?.output).toMatchObject({ skills: [{ instructions: skill.instructions }] });
});

it('replays the same approval branch, but checks the version again before running', async () => {
  const decisions = new Map();
  let current = skill;
  const resume = () =>
    new RequiredSkills({
      load: async () => [current],
      room: () => 1000,
      used: vi.fn(),
      hide: (text) => text,
      save: async (name, work) => {
        if (!decisions.has(name)) decisions.set(name, await work());
        return decisions.get(name);
      },
    });
  const original = resume();
  const first = await original.before('plugin', 'a', target);
  original.observe([{ type: 'tool-result', toolCallId: 'a', output: { type: 'json', value: first?.output } }]);
  expect(await original.before('plugin', 'b', target)).toBeNull();
  const recovered = resume();
  expect(await recovered.before('plugin', 'a', target)).toEqual(first);
  expect(await recovered.before('plugin', 'b', target)).toBeNull();
  expect(await recovered.verify('plugin', 'b')).toBeNull();
  current = { ...skill, id: 'new' };
  expect(await recovered.verify('plugin', 'b')).toMatchObject({ status: 'failed' });
  expect(await recovered.before('plugin', 'c', target)).toBeTruthy();
});

it('budgets the whole UTF-8 result and leaves no partial body', async () => {
  const gate = new RequiredSkills({
    load: async () => [{ ...skill, instructions: '天气'.repeat(200) }],
    room: () => 1000,
    used: vi.fn(),
    hide: (text) => text,
    save: (_, work) => work(),
  });
  expect(await gate.before('plugin', 'a', target)).toMatchObject({
    status: 'failed',
    summaryKey: 'toolLines.requiredSkillsUnavailable',
  });
});
