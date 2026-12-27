import { existsSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { AiError } from '@app/ai';
import type { ErrorArea } from '@app/contracts';
import { type ArgumentsHost, Catch, HttpException, InternalServerErrorException, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { ComputerServiceError } from './computers/client';

// What kind of failure an error is, for the log: PostgreSQL's code when it has one, else the error's name. Never
// its message, which for a query holds the values that were sent, such as what a person wrote.
export function kindOf(error: unknown): string {
  const code = (value: unknown) => (typeof value === 'object' && value !== null ? Reflect.get(value, 'code') : null);
  const found = code(error) ?? code(error instanceof Error ? error.cause : null);
  return typeof found === 'string' ? found : error instanceof Error ? error.name : 'unknown error';
}

// Where in Yana's code an error was thrown: the first line of its stack that is not its message.
function placeOf(error: unknown): string {
  const stack = error instanceof Error ? (error.stack ?? '') : '';
  return (
    stack
      .split('\n')
      .find((line) => line.trimStart().startsWith('at '))
      ?.trim() ?? ''
  );
}

// The newest unexpected errors, for the debug report (about/debug-report.ts): lost when the server stops. The same error
// again only counts up, so that one that repeats leaves room for the others.
type KnownError = { area: ErrorArea; code: string; status: number | null; place: string | null };
export const recentErrors: (KnownError & { count: number; first: string; last: string })[] = [];
const KEPT = 20;

// PostgreSQL's code classes, and names of errors that Node, its packages and Yana throw.
const SQLSTATE = /^(08|22|23|25|26|28|34|40|42|53|54|55|57|58|XX)[0-9A-Z]{3}$/;
const NAMES = [
  'Error',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'AbortError',
  'TimeoutError',
  'ZodError',
  'DrizzleQueryError',
  'AI_APICallError',
  // Connections, beside the system's own codes.
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
];

// The computer service's own codes (computers/client.ts).
const COMPUTER_CODES = ['no-room', 'image', 'docker', 'network', 'not-ready', 'not-ours', 'busy', 'unreachable'];

// What `kindOf` says, when it is a code or a name known here. An error may bring any other, so that is `other`.
function knownKind(error: unknown): string {
  if (error instanceof AiError) return `AiError.${error.code}`;
  if (error instanceof ComputerServiceError)
    return COMPUTER_CODES.includes(error.code) ? `computers.${error.code}` : 'ComputerServiceError';
  const kind = kindOf(error);
  return SQLSTATE.test(kind) || kind in constants.errno || NAMES.includes(kind) ? kind : 'other';
}

// The first place of the error's stack in the server's own code, such as src/chat/chat.service.ts:120, never with the
// folders above it. The stack begins with the message, which can hold a line that looks like a place: only a file that
// is there counts.
const SERVER = join(import.meta.dirname, '..');
export function ownPlace(error: unknown): string | null {
  const stack = error instanceof Error ? (error.stack ?? '') : '';
  for (const line of stack.split('\n')) {
    const at = line.lastIndexOf(`${SERVER}/`);
    if (!line.trimStart().startsWith('at ') || at === -1) continue;
    const [, file, number] = /^((?:src|dist)\/[\w./-]+\.[jt]s):(\d+)/.exec(line.slice(at + SERVER.length + 1)) ?? [];
    if (file && !file.includes('..') && existsSync(join(SERVER, file))) return `${file}:${number}`;
  }
  return null;
}

// The value when it is the HTTP status of a failure.
export const failedStatus = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 400 && value < 600 ? value : null;

// The HTTP status that a provider or a service answered with, when the error keeps one.
const statusOf = (error: unknown) =>
  typeof error === 'object' && error !== null
    ? failedStatus(Reflect.get(error, 'status') ?? Reflect.get(error, 'statusCode'))
    : null;

// Keeps an error that no person was told the reason of for the debug report. Gives its kind, for the log.
export function noteError(area: ErrorArea, error: unknown): string {
  const known: KnownError = { area, code: knownKind(error), status: statusOf(error), place: ownPlace(error) };
  const at = recentErrors.findIndex(
    (each) =>
      each.area === area && each.code === known.code && each.status === known.status && each.place === known.place,
  );
  const [before] = at === -1 ? [] : recentErrors.splice(at, 1);
  const last = new Date().toISOString();
  recentErrors.unshift({ ...known, count: (before?.count ?? 0) + 1, first: before?.first ?? last, last });
  recentErrors.splice(KEPT);
  return kindOf(error);
}

// Answers an error that no route expected with 500, as Nest does, but logs only its kind and where it was thrown.
// Nest's own handler logs the whole error, and a database error's message holds the query's values.
@Catch()
export class QuietExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger('Errors');

  override catch(exception: unknown, host: ArgumentsHost): void {
    if (exception instanceof HttpException) {
      super.catch(exception, host);
      return;
    }
    this.logger.error(`A request failed: ${noteError('requests', exception)} ${placeOf(exception)}`.trim());
    super.catch(new InternalServerErrorException(), host);
  }
}
