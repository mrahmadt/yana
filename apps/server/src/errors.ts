import { STATUS_CODES } from 'node:http';
import { type Said, say, type TextKey, type ValuesOf } from '@app/text';
import * as nest from '@nestjs/common';

// The errors that the API answers with. Each takes the key of a text (packages/text) and its values, or a `Said`
// (with what else the answer tells the page); the
// answer keeps Nest's `{ statusCode, message, error }`, with the English in `message`, and gains `textKey` and
// `textValues`, which the web shows in the person's language. Nest's own classes would take a sentence instead of a
// key, so nothing else imports them (scripts/check-server-text.ts in apps/web).
type Args<K extends TextKey> = [key: K, ...values: ValuesOf<K>] | [said: Said & { [more: string]: unknown }];

function body<K extends TextKey>(status: number, args: Args<K>) {
  const [first, ...values] = args;
  const said = typeof first === 'string' ? say(first, ...(values as ValuesOf<K>)) : first;
  return { statusCode: status, error: STATUS_CODES[status], ...said };
}

export class BadRequestException<K extends TextKey> extends nest.BadRequestException {
  constructor(...args: Args<K>) {
    super(body(400, args));
  }
}
export class UnauthorizedException<K extends TextKey> extends nest.UnauthorizedException {
  constructor(...args: Args<K>) {
    super(body(401, args));
  }
}
export class ForbiddenException<K extends TextKey> extends nest.ForbiddenException {
  constructor(...args: Args<K>) {
    super(body(403, args));
  }
}
export class NotFoundException<K extends TextKey> extends nest.NotFoundException {
  constructor(...args: Args<K>) {
    super(body(404, args));
  }
}
export class ConflictException<K extends TextKey> extends nest.ConflictException {
  constructor(...args: Args<K>) {
    super(body(409, args));
  }
}
export class GoneException<K extends TextKey> extends nest.GoneException {
  constructor(...args: Args<K>) {
    super(body(410, args));
  }
}
export class PayloadTooLargeException<K extends TextKey> extends nest.PayloadTooLargeException {
  constructor(...args: Args<K>) {
    super(body(413, args));
  }
}
export class UnsupportedMediaTypeException<K extends TextKey> extends nest.UnsupportedMediaTypeException {
  constructor(...args: Args<K>) {
    super(body(415, args));
  }
}
export class TooManyRequestsException<K extends TextKey> extends nest.HttpException {
  constructor(...args: Args<K>) {
    super(body(429, args), 429);
  }
}
export class InternalServerErrorException<K extends TextKey> extends nest.InternalServerErrorException {
  constructor(...args: Args<K>) {
    super(body(500, args));
  }
}
export class ServiceUnavailableException<K extends TextKey> extends nest.ServiceUnavailableException {
  constructor(...args: Args<K>) {
    super(body(503, args));
  }
}
export class GatewayTimeoutException<K extends TextKey> extends nest.GatewayTimeoutException {
  constructor(...args: Args<K>) {
    super(body(504, args));
  }
}
