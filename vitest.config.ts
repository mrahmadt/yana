import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'apps/computers',
      'apps/desktop',
      'apps/mobile',
      'apps/server',
      'apps/web',
      'packages/ai',
      'packages/contracts',
      'packages/search',
      'packages/text',
    ],
  },
});
