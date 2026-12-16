import { type ArgumentsHost, Catch, HttpException, InternalServerErrorException, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';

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
    this.logger.error(`A request failed: ${kindOf(exception)} ${placeOf(exception)}`.trim());
    super.catch(new InternalServerErrorException(), host);
  }
}
