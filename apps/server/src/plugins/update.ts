import type { PackageServer, PluginUpdate } from '@app/contracts';
import type { GitHubSkill } from './github';

type Package = { skills: GitHubSkill[]; servers: PackageServer[] };

const sameServer = (a: PackageServer, b: PackageServer) =>
  a.address === b.address && a.header === b.header && a.program?.text === b.program?.text && a.problem === b.problem;

// What a newer version of a package changes: skills and servers by name, the old and new text of each changed skill, and
// the names of the files beside it that changed.
export function packageChanges(before: Package, after: Package): Pick<PluginUpdate, 'skills' | 'servers'> {
  const skills: PluginUpdate['skills'] = [];
  const text = ({ description, instructions }: GitHubSkill) => ({ description, instructions });
  for (const skill of after.skills) {
    const old = before.skills.find((each) => each.name === skill.name);
    const files = [...new Set([...Object.keys(old?.files ?? {}), ...Object.keys(skill.files)])]
      .filter((path) => old?.files[path] !== skill.files[path])
      .sort()
      .map((path) => ({
        path,
        change: old?.files[path] === undefined ? 'new' : skill.files[path] === undefined ? 'gone' : 'changed',
      })) as PluginUpdate['skills'][number]['files'];
    if (!old) skills.push({ name: skill.name, change: 'new', after: text(skill), files });
    else if (files.length > 0 || old.description !== skill.description || old.instructions !== skill.instructions)
      skills.push({ name: skill.name, change: 'changed', before: text(old), after: text(skill), files });
  }
  for (const old of before.skills)
    if (!after.skills.some((each) => each.name === old.name))
      skills.push({ name: old.name, change: 'gone', before: text(old), files: [] });
  const servers: PluginUpdate['servers'] = [];
  for (const server of after.servers) {
    const old = before.servers.filter((each) => each.name === server.name);
    if (!old.some((each) => sameServer(each, server)))
      servers.push({ server, change: old.length > 0 ? 'changed' : 'new' });
  }
  for (const server of before.servers)
    if (!after.servers.some((each) => each.name === server.name)) servers.push({ server, change: 'gone' });
  return { skills, servers };
}
