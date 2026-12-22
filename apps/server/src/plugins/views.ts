import type { Client } from '@modelcontextprotocol/client';
import { z } from 'zod';

// Views of server tools (MCP Apps): an HTML page of the server that shows what a call gave. Yana keeps it with the
// reply and serves it sealed: in an origin of its own, without Yana's cookies, page or data, and loading only from the
// addresses it names.

const VIEW_MIME = 'text/html;profile=mcp-app';
// Told to every server, so that it may give its tools views.
export const VIEWS_SHOWN = { 'io.modelcontextprotocol/ui': { mimeTypes: [VIEW_MIME] } };
// A view's page, and what a call gives it, at most, in characters: a larger one is not shown.
const PAGE_MAX = 5_000_000;
const DATA_MAX = 1_000_000;
// How long a server may take to give the page.
const PAGE_TIMEOUT_MS = 15_000;

// A tool's view as the server lists it: its page's address on the server; and who may call the tool.
export function viewOfTool(meta: unknown): { view: string | null; callers: 'both' | 'assistant' | 'views' } {
  const { ui, 'ui/resourceUri': older } = (meta ?? {}) as Record<string, unknown>;
  const { resourceUri = older, visibility } = (ui ?? {}) as { resourceUri?: unknown; visibility?: unknown };
  return {
    view:
      typeof resourceUri === 'string' && resourceUri.startsWith('ui://') && resourceUri.length <= 500
        ? resourceUri
        : null,
    callers: !Array.isArray(visibility)
      ? 'both'
      : !visibility.includes('model')
        ? 'views'
        : visibility.includes('app')
          ? 'both'
          : 'assistant',
  };
}

const Addresses = z.array(z.string()).max(50).optional().catch(undefined);
const CspSchema = z.object({ connectDomains: Addresses, resourceDomains: Addresses }).catch({});
export type ViewCsp = z.output<typeof CspSchema>;

export type ViewPage = { html: string; csp: ViewCsp };

// The page of a view, read from its server. Null when it gives none that Yana shows.
export async function readView(client: Client, uri: string, signal: AbortSignal): Promise<ViewPage | null> {
  const { contents } = await client.readResource({ uri }, { timeout: PAGE_TIMEOUT_MS, signal });
  const page = contents.find((each) => each.mimeType?.replace(/\s/g, '').toLowerCase() === VIEW_MIME);
  if (!page) return null;
  const html = 'text' in page ? page.text : Buffer.from(page.blob, 'base64').toString('utf8');
  if (!html || html.length > PAGE_MAX) return null;
  return { html, csp: CspSchema.parse((page._meta?.ui as { csp?: unknown } | undefined)?.csp ?? {}) };
}

// Whether data is small enough for a view.
export const fitsView = (data: unknown) => JSON.stringify(data).length <= DATA_MAX;

// An address a view may load from: a host over https or wss, or all hosts under one.
const SOURCE = /^(https|wss):\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?\/?$/i;

// What the browser lets a view do. `sandbox` without allow-same-origin gives it an origin of its own.
export function viewPolicy(csp: ViewCsp): string {
  const from = (addresses: string[] = []) => addresses.filter((each) => SOURCE.test(each)).join(' ');
  const files = from(csp.resourceDomains);
  return [
    'sandbox allow-scripts allow-forms',
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' blob: data: ${files}`,
    `style-src 'unsafe-inline' blob: data: ${files}`,
    `img-src blob: data: ${files}`,
    `font-src blob: data: ${files}`,
    `media-src blob: data: ${files}`,
    `worker-src blob: ${files}`,
    `connect-src ${from(csp.connectDomains) || "'none'"}`,
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
  ]
    .map((rule) => rule.trim())
    .join('; ');
}
