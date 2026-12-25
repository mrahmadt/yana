import { AiError } from '@app/ai';
import type { Said } from '@app/text';

export function aiErrorSaid(error: unknown): Said {
  if (error instanceof AiError) return error.said;
  return { message: 'The provider could not be reached. Check the details and try again.' };
}
