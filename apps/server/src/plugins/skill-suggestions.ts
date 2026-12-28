import {
  type OwnPluginInput,
  PLUGIN_NAME_MAX,
  SKILL_DESCRIPTION_MAX,
  SKILL_INSTRUCTIONS_MAX,
  SKILL_NAME,
  SKILL_NAME_MAX,
  type SkillDraft,
  type SkillSuggestionAnswer,
  type SkillSuggestionCard,
  type SkillSuggestionState,
  type SkillSuggestionStates,
} from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { repliesBeside, suggestedBeside } from '../chat/group-asks';
import type { RunTool, ToolOutcome } from '../chat/tools';
import type { Db } from '../db';
import { assistants, skillSuggestions } from '../db/schema';
import { ConflictException, NotFoundException } from '../errors';
import { looksLikeSecret } from '../memory/secret-like';
import { DB } from '../tokens';
import { PluginsService, savedPlugin } from './plugins.service';

const Input = z.object({
  title: z
    .string()
    .optional()
    .describe(
      'Its name for the person, short, in their language, such as “Weekly report”. Always give it for a new skill.',
    ),
  name: z
    .string()
    .optional()
    .describe(
      'The same as a short id in English: lowercase words joined by hyphens, such as “weekly-report”. Always give it for a new skill.',
    ),
  description: z
    .string()
    .optional()
    .describe(
      'When you should use it, in one or two sentences, in the person’s language: what they ask for, not how it is done. Always give it for a new skill.',
    ),
  instructions: z
    .string()
    .describe(
      'The whole way of working, in Markdown, in the person’s language: complete enough to follow without this chat.',
    ),
  changes: z
    .string()
    .optional()
    .describe(
      'To change one of your skills: its name in <skills>. Load it first; then give the whole new instructions, not only what changed. Leave out title, name and description unless the person wants them changed.',
    ),
});

const refused = (output: string): ToolOutcome => ({ output, status: 'failed', summary: 'No skill suggested' });

// What the model reads of a card later in the chat. One that waits comes with its text, so that the person can ask for
// changes before it is saved.
export const skillLater = (card: SkillSuggestionCard, { status, pluginId }: SkillSuggestionState) => {
  const what = card.changes ? `a change of the skill ${card.changes.before.name}` : `the skill ${card.name}`;
  return {
    waiting: `Suggested ${what} on a card; it is not saved, as the person has not answered yet. Its text: ${JSON.stringify({ title: card.title, name: card.name, description: card.description, instructions: card.instructions })}`,
    saved: pluginId
      ? `The person saved ${what}, perhaps edited. Load it to use it.`
      : `The person saved ${what}, and removed the skill later.`,
    dismissed: `The person chose Don’t save for ${what}: do not suggest it again.`,
    replaced: `Suggested ${what}; a later card took its place.`,
  }[status];
};

const inputOf = ({ title, name, description, instructions }: SkillDraft): OwnPluginInput => ({
  name: title,
  skills: [{ name, description, instructions }],
});

// A skill as a model wrote it, within what a skill may be; or why not. `found`: the skill it changes, whose names and
// description stay where the model gave none.
export function skillDraftOf(
  input: { title?: string; name?: string; description?: string; instructions: string },
  found: { skill: SkillDraft } | null,
): { skill: SkillDraft } | { refused: string } {
  const skill: SkillDraft = {
    title: (input.title?.trim() || found?.skill.title || '').replace(/\s+/g, ' '),
    name: input.name?.trim() || found?.skill.name || '',
    description: input.description?.trim() || found?.skill.description || '',
    instructions: input.instructions.trim(),
  };
  if (!skill.title || !skill.description || !skill.instructions)
    return { refused: 'title, description and instructions must not be empty.' };
  if (!SKILL_NAME.test(skill.name) || skill.name.length > SKILL_NAME_MAX)
    return { refused: `name must be lowercase words joined by hyphens, at most ${SKILL_NAME_MAX} characters.` };
  for (const [part, max] of [
    ['title', PLUGIN_NAME_MAX],
    ['description', SKILL_DESCRIPTION_MAX],
    ['instructions', SKILL_INSTRUCTIONS_MAX],
  ] as const)
    if (skill[part].length > max) return { refused: `${part} has at most ${max} characters. Make it shorter.` };
  if (looksLikeSecret(Object.values(skill).join('\n')))
    return {
      refused:
        'a skill never holds a password, PIN, code or key. Leave it out, and say that the vault keeps such things.',
    };
  return { skill };
}

export type SkillReply = { assistantId: string; replyId: string; workflowId: string };

// Skills that an assistant writes in its chat. Each is saved only when the person presses Save on its card: as a plugin
// of the person's own with that one skill, given to that assistant.
@Injectable()
export class SkillSuggestions {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PluginsService) private readonly plugins: PluginsService,
  ) {}

  tool(reply: SkillReply): RunTool {
    return {
      description:
        'Suggest saving a way of working as a skill of yours, or changing one, on a card in your reply. Nothing is saved until the person presses Save.',
      input: Input,
      pending: 'Writing a skill…',
      run: async (raw, { callId }) => this.suggest(reply, callId ?? '', Input.parse(raw)),
    };
  }

  private async suggest(reply: SkillReply, callId: string, input: z.output<typeof Input>): Promise<ToolOutcome> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select id from ${assistants} where ${assistants.id} = ${reply.assistantId} for update`);
      const card = (row: typeof skillSuggestions.$inferSelect): ToolOutcome => ({
        output:
          'Suggested on a card; nothing is saved until the person presses Save. Do not repeat its text or ask again in words.',
        status: 'done',
        summary: `Suggested the skill ${row.skill.name}`,
        skillSuggestion: { id: row.id, ...row.skill, ...(row.changes && { changes: row.changes }) },
      });
      const [earlier] = await tx.select().from(skillSuggestions).where(eq(skillSuggestions.replyId, reply.replyId));
      if (earlier)
        // A recovered reply calls again: the same card.
        return earlier.workflowId === reply.workflowId && earlier.callId === callId
          ? card(earlier)
          : refused('Not suggested: a reply has one card for a skill at most.');
      const [beside] = await tx
        .select({ id: skillSuggestions.id })
        .from(skillSuggestions)
        .where(
          and(
            sql`${skillSuggestions.replyId} in ${repliesBeside(reply.replyId)}`,
            inArray(skillSuggestions.status, ['waiting', 'dismissed']),
          ),
        )
        .limit(1);
      if (beside) return refused(suggestedBeside('a skill'));
      const target = input.changes?.trim();
      const found = target ? await this.plugins.skillNamed(reply.assistantId, target, tx) : null;
      if (target && !found) return refused(`Not suggested: you have no skill named ${target}.`);
      if (found && !found.own)
        return refused(
          `Not suggested: ${target} comes with a plugin that is not one skill the person wrote, so it cannot be changed here. A new skill with another name can add to it.`,
        );
      const checked = skillDraftOf(input, found);
      if ('refused' in checked) return refused(`Not suggested: ${checked.refused}`);
      const { skill } = checked;
      if (skill.name !== target && (await this.plugins.skillNamed(reply.assistantId, skill.name, tx)))
        return refused(
          `Not suggested: you already have a skill named ${skill.name}. To change it, load it and set changes to its name; for another one, use another name.`,
        );
      // Written again before it was answered: the newer card takes its place.
      await tx
        .update(skillSuggestions)
        .set({ status: 'replaced', answeredAt: new Date() })
        .where(
          and(
            eq(skillSuggestions.assistantId, reply.assistantId),
            eq(skillSuggestions.status, 'waiting'),
            sql`${skillSuggestions.skill}->>'name' = ${skill.name}`,
          ),
        );
      const [saved] = await tx
        .insert(skillSuggestions)
        .values({
          assistantId: reply.assistantId,
          replyId: reply.replyId,
          workflowId: reply.workflowId,
          callId,
          skill,
          changes: found && { pluginId: found.pluginId, before: found.skill },
        })
        .returning();
      if (!saved) throw new Error('The suggestion was not saved');
      return card(saved);
    });
  }

  // How the cards of an assistant's chat stand, by id.
  async states(userId: string, assistantId: string): Promise<SkillSuggestionStates> {
    const [row] = await this.db
      .select({ id: assistants.id })
      .from(assistants)
      .where(and(eq(assistants.id, assistantId), eq(assistants.userId, userId)));
    if (!row) throw new NotFoundException('assistants.gone');
    return this.statesWhere(eq(skillSuggestions.assistantId, assistantId));
  }

  async statesOf(ids: string[]): Promise<SkillSuggestionStates> {
    return ids.length ? this.statesWhere(inArray(skillSuggestions.id, ids)) : {};
  }

  private async statesWhere(where: ReturnType<typeof eq>): Promise<SkillSuggestionStates> {
    const rows = await this.db
      .select({ id: skillSuggestions.id, status: skillSuggestions.status, pluginId: skillSuggestions.pluginId })
      .from(skillSuggestions)
      .where(where);
    return Object.fromEntries(rows.map(({ id, ...state }) => [id, state]));
  }

  // The person's answer on a card. Saving, giving it to the assistant and the answer are one step: all or nothing.
  async answer(userId: string, id: string, answer: SkillSuggestionAnswer): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [found] = await tx
        .select({ row: skillSuggestions })
        .from(skillSuggestions)
        .innerJoin(assistants, eq(assistants.id, skillSuggestions.assistantId))
        .where(and(eq(skillSuggestions.id, id), eq(assistants.userId, userId)))
        .for('update', { of: skillSuggestions });
      if (!found) throw new NotFoundException('plugins.suggestionGone');
      const { row } = found;
      if (row.status !== 'waiting') throw new ConflictException('plugins.skillAnswered');
      let pluginId: string | null = null;
      if (answer.decision === 'save') {
        const input = answer.plugin ?? inputOf(row.skill);
        if (row.changes) {
          const now = await this.plugins.skillNamed(row.assistantId, row.changes.before.name, tx);
          const same = ({ title, name, description, instructions }: SkillDraft) =>
            JSON.stringify([title, name, description, instructions]);
          if (now?.pluginId !== row.changes.pluginId || same(now.skill) !== same(row.changes.before))
            throw new ConflictException('plugins.skillChanged');
          const result = await this.plugins.update(userId, row.changes.pluginId, input, tx);
          if (!result) throw new ConflictException('plugins.skillChanged');
          pluginId = savedPlugin(result).id;
        } else {
          pluginId = savedPlugin(await this.plugins.create(userId, input, undefined, tx)).id;
          const given = await this.plugins.assign(userId, pluginId, row.assistantId, true, tx);
          if (given && 'error' in given) savedPlugin(given);
        }
      }
      await tx
        .update(skillSuggestions)
        .set({ status: answer.decision === 'save' ? 'saved' : 'dismissed', pluginId, answeredAt: new Date() })
        .where(eq(skillSuggestions.id, id));
    });
  }
}
