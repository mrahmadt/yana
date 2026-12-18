import { z } from 'zod';
import type { RunTool } from './tools';

// The practice action: it does nothing but ask for approval, for trying approvals. Offered only while the server's
// APPROVAL_PRACTICE is on.
export const practiceTools = (): Record<string, RunTool> => ({
  practice_action: {
    description:
      'A practice action that does nothing. Use it only when the person asks to try an approval or a practice action; never on your own.',
    input: z.object({}),
    pending: 'Running the practice action…',
    approval: () => ({ action: 'run a practice action', detail: 'It does nothing. It is here to try approvals.' }),
    run: async () => ({ output: { done: true }, status: 'done', summary: 'Ran the practice action' }),
  },
});
