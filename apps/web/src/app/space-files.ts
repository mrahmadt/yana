import type { SpaceFileView } from '@app/contracts';

// The files of one owner (all of them for null) in which every word of the search is found: in the name, the
// description, the folder or the owner's name.
export function matchingFiles(
  files: SpaceFileView[],
  owner: string | null,
  search: string,
  nameOf: (file: SpaceFileView) => string,
): SpaceFileView[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return files.filter((file) => {
    if (owner !== null && ownerId(file) !== owner) return false;
    const text = [file.name, file.description, file.folder, nameOf(file)].join('\n').toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export const ownerId = (file: SpaceFileView) => file.groupId ?? file.assistantId ?? '';
