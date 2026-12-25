import { AiError } from '@app/ai';
import { type Said, say } from '@app/text';

// Why a call of a provider failed, for the answer to the page.
export function aiErrorSaid(error: unknown): Said {
  if (error instanceof AiError) return error.said;
  return say('providers.unreachableNow');
}
