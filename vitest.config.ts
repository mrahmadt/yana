import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: ['apps/server', 'apps/web', 'packages/ai', 'packages/contracts', 'packages/search'],
  },
});
