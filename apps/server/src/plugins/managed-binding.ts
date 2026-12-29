import type { ManagedPolicy } from '@app/contracts';

export function sameCredentialBinding(a: ManagedPolicy, b: ManagedPolicy): boolean {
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
