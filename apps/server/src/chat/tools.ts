import type { z } from 'zod';

// What a tool did, for the model and for the page. `output` goes to the model only; `summary` is the line the page
// shows, written so that it never holds what was refused, such as a password.
export type ToolOutcome = { output: unknown; status: 'done' | 'failed'; summary: string };

// A tool of a reply, as the chat runs it. `pending` is the line the page shows while it runs.
export type RunTool = {
  description: string;
  input: z.ZodType;
  pending: string;
  run(input: unknown): Promise<ToolOutcome>;
};
