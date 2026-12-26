import { z } from 'zod';
import { UPDATE_RESULTS } from './updates';

// Settings, This server, About, Report a problem: what an admin may paste into a public issue. The schema is the whole
// list of what a report can say. Every field is a number, a word of a fixed list, or a name that Yana's own public lists
// have; never a text that someone wrote or that a program answered.

// The computer service's codes for a problem that stays.
export const COMPUTER_PROBLEMS = ['image', 'docker', 'network', 'not-ready', 'not-ours'] as const;

// A name of a public list, or a code: one word, so no sentence fits.
export const PUBLIC_NAME = /^[\w@][\w.:/@+-]{0,99}$/;
const name = z.string().regex(PUBLIC_NAME);
const range = z.string().regex(/^\d+(-\d+|\+)?$/);
const count = z.number().int().nonnegative();

export const DebugReportSchema = z.strictObject({
  at: z.iso.datetime(),
  version: z.string().regex(/^\d+\.\d+\.\d+(-[a-z]+\.?\d*)?$/),
  install: z.enum(['release', 'source']),
  // `none`: no update was made with the button, or its message was closed. `unknown`: the computer service does not tell.
  lastUpdate: z.enum([...UPDATE_RESULTS, 'running', 'stopped', 'unknown', 'none']),
  server: z.strictObject({
    os: z.enum(['Linux', 'macOS', 'Windows', 'other']),
    processor: z.enum(['x86-64', 'ARM64', 'other']),
    cpus: count,
    memoryGb: count,
    // Null, here and below: not known.
    freeDiskGb: count.nullable(),
    database: z
      .string()
      .regex(/^PostgreSQL \d+(\.\d+)?$/)
      .nullable(),
  }),
  // A model as `provider/model`. `custom`: a provider or a model that is in no public list.
  ai: z.strictObject({
    providers: z.array(name),
    chat: name,
    background: name,
    dictation: name,
    readAloud: name,
    pictures: name,
    videos: name,
    embedding: name,
  }),
  setup: z.strictObject({
    memory: z.enum(['off', 'basic', 'advanced', 'other']),
    search: name,
    effort: z.enum(['quick', 'balanced', 'thorough', 'other']),
    plugins: z.array(name),
    remoteAccess: z.enum(['local', 'cloud', 'custom', 'other']),
  }),
  computers: z.strictObject({
    on: z.boolean(),
    network: z.enum(['open', 'restricted']),
    ready: range,
    problem: range,
    problems: z.array(z.enum([...COMPUTER_PROBLEMS, 'other'])),
  }),
  backups: z.strictObject({
    on: z.boolean(),
    // How the last one ended: a word of `BackupFailure` when it failed.
    last: z.enum(['worked', 'incomplete', 'space', 'folder', 'interrupted', 'failed', 'other', 'none']),
  }),
  size: z.strictObject({ people: range, assistants: range, groups: range, routines: range }),
  // Requests that failed unexpectedly since the server started, newest first. `place`: in Yana's code.
  errors: z.array(
    z.strictObject({
      at: z.iso.datetime(),
      code: name,
      place: z
        .string()
        .regex(/^(src|dist)\/[\w./-]+:\d+$/)
        .nullable(),
    }),
  ),
  // `code`: a key of the server's texts.
  failedReplies: z.array(z.strictObject({ at: z.iso.datetime(), code: name, model: name })),
});
export type DebugReport = z.output<typeof DebugReportSchema>;

// The report as the admin reads and copies it: Markdown, in English for the people who read the issues.
export function debugReportText(report: DebugReport): string {
  const { server, ai, setup, computers, backups, size } = report;
  const list = (items: string[]) => items.join(', ') || 'none';
  const known = (value: string | number | null, unit = '') => (value === null ? 'not known' : `${value}${unit}`);
  const time = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
  const part = (title: string, lines: string[]) => [`**${title}**`, ...lines.map((line) => `- ${line}`)].join('\n');
  return `${[
    `### Yana debug report\n\nMade ${time(report.at)}`,
    part('Yana', [`Version: ${report.version}`, `Install: ${report.install}`, `Last update: ${report.lastUpdate}`]),
    part('Server', [
      `System: ${server.os}, ${server.processor}`,
      `CPUs: ${server.cpus}`,
      `Memory: ${server.memoryGb} GB`,
      `Free disk: ${known(server.freeDiskGb, ' GB')}`,
      `Database: ${known(server.database)}`,
    ]),
    part('AI', [
      `Providers: ${list(ai.providers)}`,
      `Chat: ${ai.chat}`,
      `Background: ${ai.background}`,
      `Dictation: ${ai.dictation}`,
      `Read aloud: ${ai.readAloud}`,
      `Pictures: ${ai.pictures}`,
      `Videos: ${ai.videos}`,
      `Memory search: ${ai.embedding}`,
    ]),
    part('Setup', [
      `Memory: ${setup.memory}`,
      `Web search: ${setup.search}`,
      `Effort: ${setup.effort}`,
      `Plugins: ${list(setup.plugins)}`,
      `Remote access: ${setup.remoteAccess}`,
    ]),
    part('Computers', [
      `On: ${computers.on ? 'yes' : 'no'}`,
      `Network: ${computers.network}`,
      `Ready now: ${computers.ready}`,
      `With a problem: ${computers.problem}`,
      `Problems: ${list(computers.problems)}`,
    ]),
    part('Backups', [`On: ${backups.on ? 'yes' : 'no'}`, `Last backup: ${backups.last}`]),
    part('Size', [
      `People: ${size.people}`,
      `Assistants: ${size.assistants}`,
      `Groups: ${size.groups}`,
      `Routines: ${size.routines}`,
    ]),
    part(
      'Recent errors, since the last start',
      report.errors.length
        ? report.errors.map(({ at, code, place }) => `${time(at)}: ${code}${place ? ` at ${place}` : ''}`)
        : ['none'],
    ),
    part(
      'Recent replies that failed',
      report.failedReplies.length
        ? report.failedReplies.map(({ at, code, model }) => `${time(at)}: ${code}, ${model}`)
        : ['none'],
    ),
  ].join('\n\n')}\n`;
}
