import { AiError } from '@app/ai';

export function aiErrorMessage(error: unknown): string {
  if (error instanceof AiError) return error.message;
  return 'The provider could not be reached. Check the details and try again.';
}
