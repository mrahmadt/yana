import { expect, it } from 'vitest';
import { z } from 'zod';
import { recentErrors } from '../quiet-errors';
import { modelTools } from './tools';

it('keeps what made a tool fail for the debug report, but not a stop', async () => {
  const controller = new AbortController();
  const tools = modelTools(
    {
      broken: {
        description: '',
        input: z.any(),
        pending: '',
        run: async () => {
          throw Object.assign(new Error('private words'), { code: 'ENOSPC' });
        },
      },
    },
    { signal: controller.signal, callsPerTurn: 10 },
  );
  await expect(tools.broken?.run({}, { id: '1', step: 0 })).rejects.toThrow('private words');
  expect(recentErrors).toMatchObject([{ area: 'tools', code: 'ENOSPC', count: 1 }]);
  expect(JSON.stringify(recentErrors)).not.toContain('private words');
  const stopped = tools.broken?.run({}, { id: '2', step: 0 });
  controller.abort();
  await expect(stopped).rejects.toThrow();
  expect(recentErrors[0]?.count).toBe(1);
});
