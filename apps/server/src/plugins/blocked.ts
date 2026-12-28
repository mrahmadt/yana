import { type BlockedPlugin, blockedAddress, catalogBlocks } from '@app/contracts';
import { gitHubAddress } from './github';

// Plugins that the catalog says must not be used, each with why. `address`: a server's, which holds for every address
// under it, or a repository or folder on GitHub (`https://github.com/<owner>/<repo>/tree/HEAD/<folder>`), on any branch.
export type Blocked = BlockedPlugin;

// An entry that this Yana cannot read is left out.
export const parseBlocked = catalogBlocks;

const startsWith = (parts: string[], start: string[]) => start.every((part, n) => parts[n] === part);

// One of the folders holds the other. A branch's name may have up to three parts, so the folder is looked for after each.
function samePlace(source: string, blocked: string): boolean {
  const [one, other] = [gitHubAddress(source), gitHubAddress(blocked)];
  if (!one || !other) return false;
  if (`${one.owner}/${one.repo}`.toLowerCase() !== `${other.owner}/${other.repo}`.toLowerCase()) return false;
  const folder = other.ref.slice(1);
  if (folder.length === 0 || one.ref.length === 0) return true;
  return [1, 2, 3]
    .filter((n) => n <= one.ref.length)
    .some((n) => {
      const own = one.ref.slice(n);
      return startsWith(own, folder) || (n === 1 && startsWith(folder, own));
    });
}

// Why a plugin is blocked, by its server's address or its place on GitHub; undefined when it is not.
export function blockedReason(list: Blocked[], plugin: { server?: string; source?: string }): string | undefined {
  return list.find(
    ({ address }) =>
      (plugin.server && blockedAddress(plugin.server, address)) || (plugin.source && samePlace(plugin.source, address)),
  )?.reason;
}
