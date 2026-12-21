import { z } from 'zod';

// Skills follow the Agent Skills standard (agentskills.io): a name of lowercase letters, digits and single hyphens,
// none at the start or end, up to 64 characters; a description of when to use it, up to 1,024.
export const SKILL_NAME_MAX = 64;
export const SKILL_DESCRIPTION_MAX = 1_024;
// A loaded skill is given whole, so its instructions are kept short enough to fit beside the conversation.
export const SKILL_INSTRUCTIONS_MAX = 30_000;
export const PLUGIN_SKILLS_MAX = 50;
export const PLUGINS_MAX = 200;
export const PLUGIN_NAME_MAX = 64;

export const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// A skill's name from a name for people: "Weekly report" → "weekly-report". Empty when nothing usable is left.
export function skillNameOf(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SKILL_NAME_MAX)
    .replace(/-+$/, '');
}

export const SkillSchema = z.object({
  name: z
    .string()
    .max(SKILL_NAME_MAX)
    .regex(SKILL_NAME, 'Use lowercase letters, digits and single hyphens, with no hyphen at the start or end'),
  description: z.string().trim().min(1, 'Say when to use it').max(SKILL_DESCRIPTION_MAX),
  instructions: z.string().trim().min(1, 'Write the instructions').max(SKILL_INSTRUCTIONS_MAX),
});
export type SkillInput = z.output<typeof SkillSchema>;

// A plugin the person writes: its name for people and its skills, each name once.
export const OwnPluginSchema = z.object({
  name: z.string().trim().min(1, 'Type a name').max(PLUGIN_NAME_MAX),
  skills: z
    .array(SkillSchema)
    .min(1)
    .max(PLUGIN_SKILLS_MAX)
    .refine((skills) => new Set(skills.map((skill) => skill.name)).size === skills.length, {
      message: 'Two skills have the same name',
    }),
});
export type OwnPluginInput = z.output<typeof OwnPluginSchema>;

export type PluginSkillView = { id: string; name: string; description: string; instructions: string };

export type PluginView = {
  id: string;
  kind: 'own' | 'github';
  name: string;
  source: string;
  commit: string | null;
  skills: PluginSkillView[];
  // The person's assistants that use it.
  assistants: string[];
  createdAt: string;
  updatedAt: string;
};
