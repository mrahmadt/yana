import { defineConfig } from 'vitest/config';

// The suite that uses the real Docker runs only with COMPUTERS_DOCKER_TEST=1 (see src/docker.test.ts).
export default defineConfig({
  test: { name: 'computers', environment: 'node', include: ['src/**/*.test.ts'], testTimeout: 30_000 },
});
