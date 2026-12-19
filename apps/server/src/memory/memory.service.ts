import type { MemorySettings } from '@app/contracts';
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { RunTool, ToolOutcome } from '../chat/tools';
import type { Db } from '../db';
import { memoryNotes } from '../db/schema';
import { SettingsStore } from '../settings/settings-store';
import { DB } from '../tokens';
import { advancedTools } from './advanced-tools';
import { type Fact, FactsService } from './facts';
import { charsOf, editNotes, NOTES_MAX_CHARS, notesUsed } from './notes';
import { looksLikeSecret, SECRET_REFUSED } from './secret-like';

export type MemoryMode = MemorySettings['mode'];
export type ReplyMemory =
  | { kind: 'basic'; notes: string; tools: Record<string, RunTool> }
  | { kind: 'advanced'; recall: () => Promise<Fact[]>; tools: Record<string, RunTool> };

const NOTES_CHANGED =
  'These notes changed while you were editing them, perhaps because the assistant saved one. Nothing was saved. Your text is still in the box: save again to replace the notes with it.';

// The archive's description of remember (`apps/api/src/memory/memory-tools.ts`).
const REMEMBER = `Save one short fact about the person to your notes, one fact per call. Your notes come back to you in every later conversation with this person. To change a note, give old_text copied from it and the new content; to remove a note, give old_text and empty content. A fact that is a note already is kept as it is. Your notes hold ${NOTES_MAX_CHARS} characters. Never call it for something the person asked you not to remember, or for a password, PIN, code or key.`;

const RememberInput = z.object({
  content: z
    .string()
    .max(2000)
    .describe('The fact, in one short line. With old_text: what replaces that note, or empty to remove it.'),
  old_text: z.string().max(2000).optional().describe('Text copied exactly from the one note to change or remove.'),
});

// What the model is told when an edit is refused.
const REFUSED: Record<'no_match' | 'many_matches' | 'notes_full', { model: string; page: string }> = {
  no_match: {
    model: 'old_text matches none of your notes, so nothing changed. Copy old_text exactly from one of these notes.',
    page: 'Couldn’t find that note in memory.',
  },
  many_matches: {
    model: 'old_text matches more than one note, so nothing changed. Copy more of the one note you mean.',
    page: 'Couldn’t tell which note to change.',
  },
  notes_full: {
    model: `your notes would grow past ${NOTES_MAX_CHARS} characters, so nothing was saved. Shorten or remove notes that matter less, then save again.`,
    page: 'Memory is full, so nothing was saved.',
  },
};

// A line of a note for the page: one line, not too long.
const shown = (note: string) => {
  const line = [...note.replace(/\s+/g, ' ').trim()];
  return line.length > 200 ? `${line.slice(0, 199).join('')}…` : line.join('');
};

// Basic memory: each assistant's notes about its person. Advanced memory is in FactsService; until then they keep
// no notes, as Off does.
@Injectable()
export class MemoryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(FactsService) private readonly facts: FactsService,
  ) {}

  async mode(): Promise<MemoryMode> {
    return ((await this.settings.get()).memory as MemorySettings | null)?.mode ?? 'off';
  }

  // Read through `db` when given (a transaction that fits a message's files), so as not to take a second connection.
  async notes(assistantId: string, db: Pick<Db, 'select'> = this.db): Promise<string> {
    const [row] = await db
      .select({ content: memoryNotes.content })
      .from(memoryNotes)
      .where(eq(memoryNotes.assistantId, assistantId));
    return row?.content ?? '';
  }

  // What a reply of the assistant gets. Basic: its notes and remember. Advanced: the facts that fit the person's newest
  // words (`query`), recalled when the reply asks (once: a recovered reply has them saved), and remember and
  // memory_search. Off: nothing.
  async forReply(assistantId: string, userId: string, query: string): Promise<ReplyMemory | null> {
    const mode = await this.mode();
    if (mode === 'basic')
      return {
        kind: 'basic',
        notes: await this.notes(assistantId),
        tools: { remember: this.remember(assistantId, userId) },
      };
    if (mode !== 'advanced') return null;
    await this.facts.convertNotes(assistantId, userId);
    return {
      kind: 'advanced',
      recall: () => this.facts.recall(assistantId, query, { preferences: true }),
      tools: advancedTools(this.facts, assistantId, userId),
    };
  }

  // A routine is a reader only: no conversion of notes, remember tool or post-reply learning.
  async forWork(
    assistantId: string,
    query: string,
    run: { routineId: string; routineRunId: string },
    signal: AbortSignal,
  ) {
    const kind = await this.mode();
    if (kind === 'basic') return { kind, notes: await this.notes(assistantId) } as const;
    if (kind !== 'advanced') return null;
    const recalled = await this.facts.recall(assistantId, query, {
      preferences: true,
      usage: { ...run, workflowId: `recall:${run.routineRunId}:initial` },
      signal,
    });
    return { kind, recalled } as const;
  }

  // The person's own edit, from the Memory page. `before`: the notes as the page read them; a save made from notes
  // that changed since is refused, so that it never erases what the assistant saved meanwhile.
  async save(assistantId: string, userId: string, notes: string, before: string): Promise<void> {
    const changed = await this.change(assistantId, userId, (current) =>
      current === before ? { ok: true, content: notes } : null,
    );
    if (!changed) throw new ConflictException(NOTES_CHANGED);
  }

  remember(assistantId: string, userId: string): RunTool {
    return {
      description: REMEMBER,
      input: RememberInput,
      pending: 'Saving to memory…',
      run: async (raw): Promise<ToolOutcome> => {
        let outcome: ToolOutcome | undefined;
        await this.change(assistantId, userId, (current) => {
          const applied = applyRemember(current, raw);
          outcome = applied.outcome;
          return applied.content === null ? null : { ok: true, content: applied.content };
        });
        if (!outcome) throw new Error('The notes were not read');
        return outcome;
      },
    };
  }

  // remember on a copy of the notes, which `commit` writes later in one go: the save before a long chat's summary.
  staged(notes: string): { tool: RunTool; notes(): string; saved(): string[] } {
    let draft = notes;
    const saved: string[] = [];
    return {
      tool: {
        description: REMEMBER,
        input: RememberInput,
        pending: 'Saving to memory…',
        run: async (raw) => {
          const { content, outcome } = applyRemember(draft, raw);
          if (content !== null && content !== draft) {
            draft = content;
            saved.push(outcome.summary);
          }
          return outcome;
        },
      },
      notes: () => draft,
      saved: () => saved,
    };
  }

  // Changes the notes as `edit` says, from what they are now. A change that lands on notes that changed meanwhile
  // (the person's page and the assistant at the same moment) reads them again and tries again. False when `edit`
  // declines.
  private async change(
    assistantId: string,
    userId: string,
    edit: (current: string) => { ok: true; content: string } | null,
  ): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const [row] = await this.db
        .select({ content: memoryNotes.content })
        .from(memoryNotes)
        .where(eq(memoryNotes.assistantId, assistantId));
      const next = edit(row?.content ?? '');
      if (!next) return false;
      if (next.content === (row?.content ?? '')) return true;
      const written = row
        ? await this.db
            .update(memoryNotes)
            .set({ content: next.content, updatedAt: new Date() })
            .where(and(eq(memoryNotes.assistantId, assistantId), eq(memoryNotes.content, row.content)))
            .returning({ id: memoryNotes.assistantId })
        : await this.db
            .insert(memoryNotes)
            .values({ assistantId, userId, content: next.content })
            .onConflictDoNothing()
            .returning({ id: memoryNotes.assistantId });
      if (written.length > 0) return true;
    }
    throw new ConflictException('Memory is being changed by something else. Try again.');
  }
}

// One call of remember on notes as text: what the model and the page are told, and the notes after it (null when the
// call was refused and nothing changes).
function applyRemember(current: string, raw: unknown): { content: string | null; outcome: ToolOutcome } {
  const input = RememberInput.parse(raw);
  if (looksLikeSecret(input.content))
    return {
      content: null,
      outcome: {
        output: { error: SECRET_REFUSED },
        status: 'failed',
        summary: 'Not saved: it looked like a password or a code.',
      },
    };
  const edit = editNotes(current, { content: input.content, oldText: input.old_text });
  if (!edit.ok) {
    const refused = REFUSED[edit.code];
    return {
      content: null,
      outcome: { output: { error: refused.model, notes: edit.entries }, status: 'failed', summary: refused.page },
    };
  }
  const { change, note, before, content } = edit;
  const summary =
    change === 'added'
      ? `Saved to memory: ${shown(note ?? '')}`
      : change === 'changed'
        ? `Changed in memory: ${shown(note ?? '')}`
        : change === 'removed'
          ? // A note that the person wrote on the Memory page may hold a secret: it is not repeated.
            looksLikeSecret(before ?? '')
            ? 'Removed a note from memory.'
            : `Removed from memory: ${shown(before ?? '')}`
          : note
            ? `Already in memory: ${shown(note)}`
            : 'Nothing to save.';
  return { content, outcome: { output: { change, note, before, used: notesUsed(content) }, status: 'done', summary } };
}

export { charsOf, NOTES_MAX_CHARS };
