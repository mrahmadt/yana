import type { PayBook } from '../vault/payments';

// For the tests of the computer tools: a space without a spending limit.
export const NO_LIMITS: PayBook = { refusal: async () => null, take: async () => null, putBack: async () => {} };
