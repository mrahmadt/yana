import type { ImageRef, PdfRef } from '@app/ai';
import type { MessageFile } from '@app/contracts';
import type { z } from 'zod';

// What a tool did, for the model and for the page. `output` goes to the model only; `summary` is the line the page
// shows, written so that it never holds what was refused, such as a password.
export type ToolOutcome = {
  output: unknown;
  status: 'done' | 'failed';
  summary: string;
  // Pages the call found or read, which the page links; a page read's link holds the page's first pictures.
  links?: { title: string; url: string; pictures?: { url: string; alt: string }[] }[];
  // A search's whole query, when `summary` holds only its start.
  // Kept for short queries too, so the page can tell which way the query reads.
  query?: string;
  // When the provider ran several searches in one call, all their queries in order.
  queries?: string[];
  // The person's file that the call read or handed back.
  file?: MessageFile;
  // A picture that the call gives the model beside `output`: read when the request is sent, never kept as bytes. And
  // pictures of a PDF's pages, and a PDF as itself, the same way.
  image?: ImageRef;
  images?: ImageRef[];
  document?: PdfRef;
};

// A tool of a reply, as the chat runs it. `pending` is the line the page shows while it runs.
export type RunTool = {
  description: string;
  input: z.ZodType;
  pending: string;
  // `signal`: aborts when the reply is stopped; `callId`: the call's id, as the provider named it, in a reply.
  run(input: unknown, context: { signal: AbortSignal; callId?: string }): Promise<ToolOutcome>;
  // Whether this call needs the person's approval, and what the card says. Null: it runs without asking. Written by code
  // from the call's input, never by the model, so the card shows what will really run. `action` completes
  // "{{name}} wants to …" and "Not allowed: …".
  approval?: (input: unknown) => { action: string; detail?: string } | null;
};
