import { randomUUID } from 'node:crypto';
import type { ComputersService } from '../computers/computers.service';

// Where a loaded skill's files are put on the assistant's computer.
export const skillFolder = (name: string) => `/home/yana/skills/${name}`;

type Computer = Pick<ComputersService, 'run' | 'file'>;

// Puts a skill's files in ~/skills/<name>, as they are in the plugin: the folder is emptied with one command, each file
// written with the computer's write (a new file needs no earlier read), and files that start with "#!" made runnable.
// `name` follows SKILL_NAME, and the paths come from the plugin's saved files, so neither can leave the folder.
// Returns the folder and the files the computer refused (as one too large once sent), or why it could not be done.
export async function copySkillFiles(
  computers: Computer,
  assistantId: string,
  name: string,
  files: Record<string, string>,
  signal: AbortSignal,
  show?: (line: string) => void,
): Promise<{ folder: string; skipped: string[] } | { error: string }> {
  const folder = skillFolder(name);
  const state = (now: string) =>
    show?.(now === 'starting' ? 'Starting the computer…' : `Putting the files of skill ${name} on the computer…`);
  try {
    const command = async (line: string) => {
      const result = await computers.run(
        assistantId,
        { runId: randomUUID(), command: line, cwd: '/home/yana', timeoutSeconds: 60 },
        signal,
        state,
      );
      if (result.code !== 0) throw new Error(result.output.trim() || `It ended with code ${result.code}`);
    };
    await command(`rm -rf -- '${folder}' && mkdir -p -- '${folder}'`);
    const runnable: string[] = [];
    const skipped: string[] = [];
    for (const [path, content] of Object.entries(files)) {
      const answer = await computers.file(
        assistantId,
        { op: 'write', path: `${folder}/${path}`, content, cwd: folder },
        signal,
        state,
      );
      if (answer.ok !== true) {
        skipped.push(path);
        continue;
      }
      if (content.startsWith('#!')) runnable.push(`'${folder}/${path.replaceAll("'", `'\\''`)}'`);
    }
    if (runnable.length > 0) await command(`chmod +x -- ${runnable.join(' ')}`);
    return { folder, skipped };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
