import { en } from '@app/text';
import { HttpException } from '@nestjs/common';
import { BASE_ERROR_CODES } from 'better-auth';
import { TWO_FACTOR_ERROR_CODES } from 'better-auth/plugins/two-factor';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BadRequestException, ConflictException, NotFoundException } from './errors';
import { parseBody } from './http';

const answerOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error instanceof HttpException ? error.getResponse() : error;
  }
};

describe('an error of the API', () => {
  it('has Nest’s answer, with the key and the values beside the English', () => {
    const error = new NotFoundException('spaces.gone');
    expect(error.message).toBe('This space no longer exists');
    expect(error.getStatus()).toBe(404);
    expect(error.getResponse()).toEqual({
      statusCode: 404,
      message: 'This space no longer exists',
      error: 'Not Found',
      textKey: 'spaces.gone',
    });
    expect(new ConflictException('places.full', { count: 50 }).getResponse()).toMatchObject({
      message: 'You can save up to 50 places. Delete one first.',
      textKey: 'places.full',
      textValues: { count: 50 },
    });
  });

  it('has no key for a sentence that comes from elsewhere', () => {
    expect(new BadRequestException({ message: 'From a provider' }).getResponse()).toEqual({
      statusCode: 400,
      message: 'From a provider',
      error: 'Bad Request',
    });
  });

  // The page finds the key by Zod's own words: a new version of Zod that changes them fails here.
  it.each([
    [z.string().max(5), 'too long', 'textTooLong', { count: 5 }],
    [z.string().min(2), 'a', 'textTooShort', { count: 2 }],
    [z.number().max(5), 6, 'numberTooBig', { limit: 5 }],
    [z.number().min(2), 1, 'numberTooSmall', { limit: 2 }],
    [z.url(), 'x', 'url', undefined],
  ])('keeps Zod’s words for a field and adds the key (%#)', (schema, value, key, textValues) => {
    const zods = schema.safeParse(value).error?.issues[0]?.message;
    const answer = answerOf(() => parseBody(z.object({ field: schema }), { field: value }));
    expect(answer).toMatchObject({ message: `field: ${zods}`, textKey: `validation.${key}` });
    expect((answer as { textValues?: unknown }).textValues).toEqual(textValues);
  });
});

it('has the English of Better Auth’s errors as Better Auth writes it', () => {
  const codes: Record<string, { message: string }> = { ...BASE_ERROR_CODES, ...TWO_FACTOR_ERROR_CODES };
  const { SETUP_LINK_REQUIRED, ...theirs } = en.auth;
  for (const [code, message] of Object.entries(theirs)) expect(codes[code]?.message, code).toBe(message);
});
