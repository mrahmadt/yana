import type { ManagedInstallation } from '@app/contracts';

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
