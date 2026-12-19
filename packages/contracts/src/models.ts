import { z } from 'zod';

// Shared by the AI settings and the routines, apart from the rest of the contracts so neither imports the other.
export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

// A model of a connection. `effort` left out or null: the provider's default.
export const ModelRefSchema = z.object({
  connectionId: z.uuid(),
  model: z.string().min(1).max(300),
  effort: z.enum(REASONING_EFFORTS).nullable().optional(),
});
export type ModelRef = z.output<typeof ModelRefSchema>;
