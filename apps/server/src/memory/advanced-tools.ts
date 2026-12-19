import { z } from 'zod';
import type { RunTool } from '../chat/tools';
import { FACT_MAX_CHARS, type FactsService, factLine, shownFact } from './facts';
import { looksLikeSecret, SECRET_REFUSED } from './secret-like';

// What memory_search gives back at most, in characters.
const SEARCH_MAX_CHARS = 4000;

// The tools of Advanced memory, for one assistant and its person.

const RememberInput = z.object({
  content: z
    .string()
    .max(FACT_MAX_CHARS)
    .describe('The fact, in one short line. With replaces: the fact’s new text, or empty to forget it.'),
  kind: z
    .enum(['fact', 'preference'])
    .optional()
    .describe('preference for a lasting way the person wants your help; fact otherwise.'),
  replaces: z.uuid().optional().describe('The id of a saved fact to change or forget, from <memory> or memory_search.'),
});

const SearchInput = z.object({
  query: z.string().trim().min(1).max(500).describe('What to look for, in a few words.'),
});

const PAGE: Record<'secret' | 'no_match' | 'full' | 'empty', { model: string; page: string }> = {
  secret: { model: SECRET_REFUSED, page: 'Not saved: it looked like a password or a code.' },
  no_match: {
    model: 'No saved fact has that id, or it changed meanwhile, so nothing changed. Search memory for it again.',
    page: 'Couldn’t find that fact in memory.',
  },
  full: {
    model: 'Memory is full, so nothing was saved. Forget facts that matter less, then save again.',
    page: 'Memory is full, so nothing was saved.',
  },
  empty: { model: 'There was nothing to save.', page: 'Nothing to save.' },
};

export function advancedTools(facts: FactsService, assistantId: string, userId: string): Record<string, RunTool> {
  return {
    remember: {
      description:
        'Save one lasting fact or preference about the person, one per call; it comes back to you when it fits a later message. To change a saved fact, give its id in replaces and the new text; to forget it, give its id and empty content. A fact that is saved already is kept as it is. Never call it for something the person asked you not to remember, or for a password, PIN, code or key.',
      input: RememberInput,
      pending: 'Saving to memory…',
      run: async (raw) => {
        const input = RememberInput.parse(raw);
        const result = await facts.save(assistantId, userId, {
          content: input.content,
          kind: input.kind ?? 'fact',
          source: 'chat',
          replaces: input.replaces,
        });
        if ('error' in result) {
          const refused = PAGE[result.error];
          return { output: { error: refused.model }, status: 'failed', summary: refused.page };
        }
        if (result.change === 'removed')
          return {
            output: { change: 'removed' },
            status: 'done',
            summary: looksLikeSecret(result.before)
              ? 'Removed a fact from memory.'
              : `Removed from memory: ${shownFact(result.before)}`,
          };
        const line = shownFact(result.fact.content);
        const summary =
          result.change === 'added'
            ? `Saved to memory: ${line}`
            : result.change === 'changed'
              ? `Changed in memory: ${line}`
              : `Already in memory: ${line}`;
        return { output: { change: result.change, id: result.fact.id }, status: 'done', summary };
      },
    },
    memory_search: memorySearch(facts, assistantId),
  };
}

export function memorySearch(
  facts: FactsService,
  assistantId: string,
  run?: { routineId: string; routineRunId: string },
): RunTool {
  return {
    description:
      'Find saved facts about the person that are not in <memory>. Call it before saying that you do not know or do not remember something. An empty result means nothing that fits is saved.',
    input: SearchInput,
    pending: 'Searching memory…',
    run: async (raw, { step, callId, signal }) => {
      const { query } = SearchInput.parse(raw);
      const found = await facts.recall(assistantId, query, {
        limit: 10,
        ...(run && { signal, usage: { ...run, workflowId: `recall:${run.routineRunId}:${step}:${callId}` } }),
      });
      // At most SEARCH_MAX_CHARS, so that the next call of the reply fits the model.
      const lines: string[] = [];
      let used = 0;
      for (const line of found.map(factLine)) {
        if (used + line.length > SEARCH_MAX_CHARS) break;
        lines.push(line);
        used += line.length;
      }
      return {
        output: { facts: lines },
        status: 'done',
        summary: found.length ? 'Searched memory' : 'Searched memory: nothing found',
      };
    },
  };
}
