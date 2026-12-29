import type { ManagedInstallation, ManagedPolicy, PluginView, SkillInput } from '@app/contracts';

export type ManagedPreview = { policy: ManagedPolicy; skills: SkillInput[] };

export function skillChanges(plugin: PluginView, preview: ManagedPreview) {
  const prior = plugin.installation?.policy.companion?.skills ?? {};
  const next = preview.policy.companion?.skills ?? {};
  const names = new Set([...Object.keys(prior), ...Object.keys(next)]);
  return [...names].flatMap((name) => {
    const before = prior[name];
    const after = next[name];
    const instructions =
      !!before &&
      !!after &&
      plugin.skills.find((s) => s.name === name)?.instructions !==
        preview.skills.find((s) => s.name === name)?.instructions;
    return before === after && !instructions ? [] : [{ name, before, after, instructions }];
  });
}

// Match the server's reviewed credential binding; labels and tool order do not change delivery.
export function sameCredentialBinding(a: ManagedPolicy, b: ManagedPolicy) {
  if (a.access !== b.access) return false;
  const left = Object.entries(a.settings ?? {})[0];
  const right = Object.entries(b.settings ?? {})[0];
  if (!left || !right) return !left && !right;
  const [id, source] = left;
  const [nextId, target] = right;
  return (
    id === nextId &&
    source.scope === target.scope &&
    source.header === target.header &&
    source.header === a.headers?.[0].name &&
    target.header === b.headers?.[0].name &&
    source.tools.length === target.tools.length &&
    source.tools.every((tool) => target.tools.includes(tool))
  );
}

export type Action = 'install' | 'reinstall' | 'pause' | 'enable' | 'upgrade' | 'retry' | 'reset' | 'remove' | 'erase';

export function managedStatus(row: ManagedInstallation) {
  if (row.state === 'pending') {
    if (row.desired === 'paused') return 'pausing';
    if (row.desired !== 'running') return 'removing';
  }
  return row.state;
}

export function managedActions(row: ManagedInstallation | undefined, image: string | undefined): Action[] {
  if (!row) return image ? ['install'] : [];
  if (row.state === 'retained') return image ? ['reinstall', 'erase'] : ['erase'];
  if (row.desired === 'retain' || row.desired === 'delete') return [];
  const update = image && image !== row.image;
  if (row.state === 'attention')
    return update ? ['upgrade', 'remove'] : image ? ['retry', 'reset', 'remove'] : ['remove'];
  if (row.state === 'blocked') return update ? ['upgrade', 'remove'] : ['remove'];
  const choices: Action[] = [];
  if (row.desired === 'running') choices.push('pause');
  else if (image === row.image) choices.push('enable');
  if (update) choices.push('upgrade');
  return [...choices, 'remove'];
}
