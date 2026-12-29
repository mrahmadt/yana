import { ManagedPluginSchema, type ManagedPolicy, readSkillFile, type SkillInput, SkillSchema } from '@app/contracts';
import { GITHUB_FILE_MAX, GITHUB_FILES_MAX, GITHUB_TOTAL_MAX, GitHubProblem, pinnedGitHub } from './github';

function invalid(): never {
  throw new GitHubProblem('plugins.managedChanged');
}

// Only the two instruction fields are supported. Never silently discard duplicate keys or hook declarations.
function instruction(text: string, name: string): SkillInput {
  const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text.replace(/\r\n?/g, '\n'))?.[1];
  if (!header || /^\s*#!/m.test(text)) invalid();
  const keys = new Set(['name', 'description']);
  let block = false;
  for (const line of header.split('\n')) {
    if (!line.trim() || (block && /^[ \t]/.test(line))) continue;
    const colon = line.indexOf(':');
    if (colon < 0 || !keys.delete(line.slice(0, colon))) invalid();
    block = /^[>|][+-]?$/.test(line.slice(colon + 1).trim());
  }
  const skill = SkillSchema.safeParse(readSkillFile(text));
  if (!skill.success || skill.data.name !== name) invalid();
  return skill.data;
}

export async function managedCompanion(companion: NonNullable<ManagedPolicy['companion']>): Promise<SkillInput[]> {
  const reviewed = ManagedPluginSchema.shape.companion.safeParse(companion).data;
  if (!reviewed) invalid();
  const names = Object.keys(reviewed.skills).sort();
  if (names.length > GITHUB_FILES_MAX) invalid();

  const folders = new Set(['skills', ...names.map((name) => `skills/${name}`)]);
  const files = new Map(names.map((name) => [`skills/${name}/SKILL.md`, name]));
  const sizes = new Map<string, number>();
  let total = 0;
  try {
    const source = await pinnedGitHub(reviewed.github);
    for (const { path, type, mode, size } of source.entries) {
      if (type === 'tree' && mode === '040000' && folders.delete(path)) continue;
      if (
        type !== 'blob' ||
        mode !== '100644' ||
        !files.has(path) ||
        sizes.has(path) ||
        !size ||
        !Number.isInteger(size) ||
        size < 0 ||
        size > GITHUB_FILE_MAX
      )
        invalid();
      total += size;
      if (total > GITHUB_TOTAL_MAX) invalid();
      sizes.set(path, size);
    }
    if (sizes.size !== files.size) invalid();
    const skills: SkillInput[] = [];
    for (const [path, name] of files) {
      const text = await source.text(path, sizes.get(path) ?? invalid());
      skills.push(instruction(text ?? invalid(), name));
    }
    return skills;
  } catch (error) {
    if (error instanceof GitHubProblem && error.message === 'plugins.managedChanged') throw error;
    throw new GitHubProblem('plugins.managedUnavailable');
  }
}
