import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: ['apps/server', 'packages/ai', 'packages/contracts', 'packages/search'],
  },
});
