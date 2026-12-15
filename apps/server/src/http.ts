import { BadRequestException } from '@nestjs/common';
import type { z } from 'zod';

// Reads a request body with a schema. The first problem becomes the error's message.
export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.join('.');
    throw new BadRequestException(issue ? `${field ? `${field}: ` : ''}${issue.message}` : 'The request is not valid');
  }
  return parsed.data;
}
