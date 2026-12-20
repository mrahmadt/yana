import { z } from 'zod';
import type { RunTool, ToolOutcome } from '../chat/tools';
import {
  OPEN_WORK_MAX,
  OPEN_WORK_NOTES_MAX,
  OPEN_WORK_TITLE_MAX,
  type OpenWorkService,
  shortId,
} from './open-work.service';

const AddInput = z.object({
  title: z.string().trim().min(1).max(OPEN_WORK_TITLE_MAX).describe('What you owe, in a few words.'),
  notes: z
    .string()
    .max(OPEN_WORK_NOTES_MAX)
    .optional()
    .describe('What you need to go on later: what is asked, what you wait for, what was decided.'),
});

const UpdateInput = z.object({
  id: z.string().describe('The item’s id, as in <open_work>: eight characters.'),
  title: z.string().trim().min(1).max(OPEN_WORK_TITLE_MAX).optional(),
  notes: z.string().max(OPEN_WORK_NOTES_MAX).optional(),
  status: z.enum(['open', 'done']).optional(),
});

const SECRET =
  'Secrets such as passwords, PINs, codes and keys are never kept in open work, so nothing changed. Tell the person that you did not keep it, and do not repeat the secret.';

const failed = (model: string, page: string): ToolOutcome => ({
  output: { error: model },
  status: 'failed',
  summary: page,
});

// The tools of an assistant's open work, for one assistant and its person, in every reply of the person's chat.
export function openWorkTools(work: OpenWorkService, assistantId: string, userId: string): Record<string, RunTool> {
  return {
    open_work_add: {
      description:
        'Add an item to your open work with the person: something you promised to do for them later, or work that waits for something. Your open work comes with every message they send until the item is done. Not for what you finish in this reply, and not for facts about the person.',
      input: AddInput,
      pending: 'Adding to open work…',
      run: async (raw) => {
        const input = AddInput.parse(raw);
        const result = await work.add(assistantId, userId, input);
        if ('error' in result)
          return result.error === 'secret'
            ? failed(SECRET, 'Not added: it looked like a password or a code.')
            : failed(
                `Your open work is full (${OPEN_WORK_MAX} open items), so nothing was added. Mark finished items done first.`,
                'Open work is full, so nothing was added.',
              );
        const id = shortId(result.item.id);
        return {
          output: {
            id,
            change: result.change,
            ...(result.notesKept && { note: 'Its notes were not changed; use open_work_update to change them.' }),
          },
          status: 'done',
          summary: `${result.change === 'added' ? 'Added to open work' : 'Already in open work'}: ${result.item.title}`,
        };
      },
    },
    open_work_update: {
      description:
        'Change an item of your open work by its id: mark it done once it is really finished, open it again, or change its title or notes.',
      input: UpdateInput,
      pending: 'Changing open work…',
      run: async (raw) => {
        const input = UpdateInput.parse(raw);
        const result = await work.update(assistantId, input.id, input);
        if ('error' in result) {
          if (result.error === 'secret') return failed(SECRET, 'Not changed: it looked like a password or a code.');
          if (result.error === 'full')
            return failed(
              `Your open work is full (${OPEN_WORK_MAX} open items), so the item was not opened again. Mark finished items done first.`,
              'Open work is full, so nothing was opened again.',
            );
          if (result.error === 'shared')
            return failed(
              `Two items of your open work share that id, so nothing changed: ${result.items.map((row) => JSON.stringify(row.title)).join(' and ')}.`,
              'Couldn’t find that item in open work.',
            );
          const open = 'open' in result ? result.open : [];
          const now = open.map((row) => `- [${shortId(row.id)}] ${row.title}`).join('\n');
          return failed(
            `No item of your open work has that id, so nothing changed. Your open items now:\n${now || '(none)'}`,
            'Couldn’t find that item in open work.',
          );
        }
        const lead = {
          done: 'Done',
          opened: 'Opened again',
          changed: 'Changed in open work',
          unchanged: 'Already in open work',
        }[result.change];
        // The item's reminder goes with it: say so, so that the model does not look for it in vain.
        return {
          output: {
            id: shortId(result.item.id),
            change: result.change,
            ...(result.reminderDeleted && { reminder: 'Its reminder was deleted.' }),
          },
          status: 'done',
          summary: `${lead}: ${result.item.title}${result.reminderDeleted ? ' · reminder deleted' : ''}`,
        };
      },
    },
  };
}
